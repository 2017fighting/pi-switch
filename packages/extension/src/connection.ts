import {
  ChunkAssembler,
  PROTOCOL_VERSION,
  encodeChunked,
  encodeFrame,
  readIncoming,
  type Envelope,
  type ExtensionFrame,
  type Heartbeat,
  type HelloExtension,
  type HistoryReply,
  type InstanceUpdateRequest,
  type Machine,
  type SessionEvent,
} from "@piswitch/protocol"
import type { PiSwitchConnectionStatus } from "./presence"

export const HEARTBEAT_INTERVAL_MS = 10_000

/** How long a cut socket waits before dialling again, inside the 30 s stale window. */
export const RECONNECT_DELAY_MS = 1_000

/** Stop sending from the outbox above this much queued on the client socket. */
export const EXTENSION_SEND_HIGH_WATER_BYTES = 4 * 1024 * 1024

/**
 * Codes the server uses to refuse a socket it will refuse again: a bad hello or
 * a protocol range this build will not negotiate. Dialling again would only
 * repeat the refusal, so the connection stops instead of looping.
 */
function isFatalClose(code: number): boolean {
  return code === 4400 || code === 4406
}

export type ExtensionHello = Omit<HelloExtension, "v" | "type" | "role" | "protocol">

export interface ExtensionConnectionOptions {
  server: string
  token: string
  hello: ExtensionHello
  heartbeatMs?: number
  /** How long to wait before dialling again after a cut socket. */
  reconnectMs?: number
  /** A command the server relayed to this instance's socket. */
  onCommand?: (frame: Envelope) => void
  /**
   * A plugin frame the server relayed onto this socket: a browser's answer or
   * cancel. The capability that owns it decides what the frame means.
   */
  onPlugin?: (frame: Envelope) => void
  /** How many browsers the server counts on this instance, on every change. */
  onPresence?: (remoteClients: number) => void
  onStatus?: (status: PiSwitchConnectionStatus) => void
  onLog?: (message: string) => void
  /**
   * A request the server relayed onto this socket (`history.page`,
   * `history.blob.get`, `completion.list`, `completion.query`,
   * `plugin.listPending`). Answer it with `reply` or `sendFrame`.
   */
  onRequest?: (frame: Envelope) => void
  /**
   * One heartbeat tick, before the heartbeat itself is written. The extension
   * uses it to re-read the machine file every instance on the machine shares, so
   * a name another pi wrote reaches this one within a heartbeat.
   */
  onHeartbeat?: () => void
  /** The hello is on the wire, so the first frames may follow it. */
  onOpen?: () => void
  /** Pause the outbox while the client socket has more than this queued. */
  sendHighWaterBytes?: number
}

interface WebSocketWithHeaders {
  new (
    url: string,
    options: { headers: Record<string, string>; perMessageDeflate?: boolean },
  ): WebSocket
}

/** Turn the configured server base URL into the token-protected extension hop. */
export function extensionSocketUrl(server: string): string {
  const url = new URL(server)
  if (url.pathname === "" || url.pathname === "/") url.pathname = "/ext"
  return url.toString()
}

/**
 * One socket, one instance: the server binds the instance id at hello and does
 * not re-read it from later frames. A cut socket is dialled again with the same
 * id, which the server sees as the reattach it is: the instance is held stale in
 * the meantime and the delta after the last entry it holds is requested.
 *
 * Frames over the transport threshold are chunked, and a backed-up client
 * socket pauses the outbox instead of growing it without bound.
 */
export class ExtensionConnection {
  readonly #options: ExtensionConnectionOptions
  readonly #assembler = new ChunkAssembler()
  #socket: WebSocket | undefined
  #heartbeat: ReturnType<typeof setInterval> | undefined
  #outbox: string[] = []
  #flushTimer: ReturnType<typeof setTimeout> | undefined
  #reconnect: ReturnType<typeof setTimeout> | undefined
  /** Set once nobody wants a socket on this instance again. */
  #closed = false

  constructor(options: ExtensionConnectionOptions) {
    this.#options = options
  }

  start(): void {
    if (this.#socket || this.#closed) return
    this.#setStatus({ phase: "connecting" })
    this.#connect()
  }

  #connect(): void {
    const SocketConstructor = WebSocket as unknown as WebSocketWithHeaders
    let socket: WebSocket
    try {
      socket = new SocketConstructor(extensionSocketUrl(this.#options.server), {
        headers: { Authorization: `Bearer ${this.#options.token}` },
        perMessageDeflate: true,
      })
    } catch (error) {
      this.#log(
        `could not dial ${this.#options.server}: ${error instanceof Error ? error.message : String(error)}`,
      )
      this.#setStatus({ phase: "reconnecting", reason: "dial error" })
      this.#scheduleReconnect()
      return
    }
    this.#socket = socket

    socket.onopen = () => {
      if (this.#socket !== socket) return
      this.#assembler.clear()
      const hello: HelloExtension = {
        v: PROTOCOL_VERSION,
        type: "hello",
        role: "extension",
        protocol: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
        ...this.#options.hello,
      }
      socket.send(encodeFrame(hello))

      const heartbeat: Heartbeat = { v: PROTOCOL_VERSION, type: "heartbeat" }
      const interval = this.#options.heartbeatMs ?? HEARTBEAT_INTERVAL_MS
      this.#heartbeat = setInterval(() => {
        if (socket.readyState !== WebSocket.OPEN) return
        this.#options.onHeartbeat?.()
        socket.send(encodeFrame(heartbeat))
      }, interval)

      this.#setStatus({ phase: "connected" })
      this.#options.onOpen?.()
    }

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return
      const read = readIncoming(event.data, this.#assembler)
      if (read === null) return
      if (!read.ok) {
        this.#log(`unreadable frame from ${this.#options.server}: ${read.code}`)
        return
      }
      if (read.frame.type === "hello" && read.frame.ok === false) {
        const code = String(read.frame.code)
        this.#log(`server refused ${this.#options.hello.instanceId}: ${code}`)
        this.#setStatus({ phase: "error", reason: code })
        return
      }
      if (read.frame.type === "presence.updated" && typeof read.frame.remoteClients === "number") {
        this.#options.onPresence?.(read.frame.remoteClients)
        return
      }
      if (read.frame.type.startsWith("cmd.")) {
        this.#options.onCommand?.(read.frame)
        return
      }
      // The plugin family is opaque: everything except the listPending request
      // is a browser record the capability's bridge owns.
      if (read.frame.type.startsWith("plugin.") && read.frame.type !== "plugin.listPending") {
        this.#options.onPlugin?.(read.frame)
        return
      }
      if (
        read.frame.type === "history.page" ||
        read.frame.type === "history.blob.get" ||
        read.frame.type === "plugin.listPending" ||
        read.frame.type === "completion.list" ||
        read.frame.type === "completion.query"
      ) {
        this.#options.onRequest?.(read.frame)
      }
    }

    socket.onerror = () => {
      this.#log(`connection error to ${this.#options.server}`)
      if (!this.#closed) this.#setStatus({ phase: "reconnecting", reason: "connection error" })
    }

    socket.onclose = (event) => {
      if (this.#socket !== socket) return
      this.#socket = undefined
      // A cut socket watches nothing: the terminal must not keep claiming a web
      // client until the server has counted the new socket's watchers.
      this.#options.onPresence?.(0)
      this.#stopHeartbeat()
      this.#stopFlush()
      if (this.#closed) {
        this.#setStatus({ phase: "closed" })
        return
      }

      const detail = event.reason ? `${event.code} ${event.reason}` : String(event.code)
      if (isFatalClose(event.code)) {
        this.#closed = true
        this.#log(`server closed the connection for good (${detail})`)
        this.#setStatus({ phase: "error", reason: detail })
        return
      }
      if (event.code !== 1000) {
        this.#log(`connection closed (${detail}); dialling again`)
      }
      this.#setStatus(
        event.code === 1000 ? { phase: "reconnecting" } : { phase: "reconnecting", reason: detail },
      )
      this.#scheduleReconnect()
    }
  }

  #scheduleReconnect(): void {
    if (this.#closed || this.#reconnect) return
    const delay = this.#options.reconnectMs ?? RECONNECT_DELAY_MS
    this.#reconnect = setTimeout(() => {
      this.#reconnect = undefined
      if (!this.#closed) this.#connect()
    }, delay)
  }

  /** pi's session name or model changed; the server fans this out as `instance.updated`. */
  rename(name: string, model?: string | null): void {
    if (!this.#socket || this.#socket.readyState !== WebSocket.OPEN) return
    const frame: InstanceUpdateRequest = {
      v: PROTOCOL_VERSION,
      type: "instance.updated",
      name,
      ...(model !== undefined ? { model } : {}),
    }
    this.#sendChunked(frame)
  }

  /**
   * The machine's name changed in the file every pi on it reads. The server
   * renames every instance the machine hosts — this one included — so the other
   * sessions on the machine do not wait for their own heartbeat to catch up.
   */
  renameMachine(machine: Machine): void {
    if (!this.#socket || this.#socket.readyState !== WebSocket.OPEN) return
    const frame: InstanceUpdateRequest = {
      v: PROTOCOL_VERSION,
      type: "instance.updated",
      name: this.#options.hello.name,
      machine,
    }
    this.#sendChunked(frame)
  }

  /**
   * A projected pi event. The server stamps the instance id and a seq, so the
   * frame is written without either; nothing is buffered while disconnected.
   */
  sendEvent(event: SessionEvent): void {
    this.sendFrame(event)
  }

  /** An extension-written frame outside the projected session family, such as a response. */
  sendFrame(frame: ExtensionFrame): void {
    this.#sendChunked(frame)
  }

  /** The answer to a relayed history request; the server stamps the instance id. */
  reply(reply: HistoryReply): void {
    this.sendFrame(reply)
  }

  /** Close cleanly, so the server skips stale and removes the instance now. */
  close(reason = "session_shutdown"): void {
    this.#closed = true
    this.#options.onPresence?.(0)
    this.#setStatus({ phase: "closed" })
    this.#stopHeartbeat()
    this.#stopFlush()
    if (this.#reconnect) clearTimeout(this.#reconnect)
    this.#reconnect = undefined
    const socket = this.#socket
    this.#socket = undefined
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close(1000, reason)
  }

  /**
   * Send one logical frame: split above the transport threshold, and stop
   * writing when the client's own queue is high so a big history answer does
   * not grow without bound. Bun's client has no `drain` event, so the outbox
   * retries on a short timer while the socket is still backed up.
   */
  #sendChunked(frame: ExtensionFrame): void {
    const socket = this.#socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    this.#outbox.push(...encodeChunked(frame))
    this.#flush()
  }

  #flush(): void {
    const socket = this.#socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return

    const highWater = this.#options.sendHighWaterBytes ?? EXTENSION_SEND_HIGH_WATER_BYTES
    while (this.#outbox.length > 0) {
      if (socket.bufferedAmount > highWater) {
        this.#scheduleFlush()
        return
      }
      const piece = this.#outbox[0]!
      this.#outbox.shift()
      try {
        const writer = socket as unknown as { send(data: string, compress?: boolean): void }
        writer.send(piece, true)
      } catch {
        this.#outbox.unshift(piece)
        this.#scheduleFlush()
        return
      }
    }
  }

  #scheduleFlush(): void {
    if (this.#flushTimer) return
    this.#flushTimer = setTimeout(() => {
      this.#flushTimer = undefined
      this.#flush()
    }, 10)
  }

  #stopFlush(): void {
    if (this.#flushTimer) clearTimeout(this.#flushTimer)
    this.#flushTimer = undefined
    this.#outbox.length = 0
  }

  #stopHeartbeat(): void {
    if (this.#heartbeat) clearInterval(this.#heartbeat)
    this.#heartbeat = undefined
  }

  #setStatus(status: PiSwitchConnectionStatus): void {
    this.#options.onStatus?.(status)
  }

  #log(message: string): void {
    if (this.#options.onLog) this.#options.onLog(message)
  }
}
