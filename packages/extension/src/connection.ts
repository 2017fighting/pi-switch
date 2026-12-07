import {
  PROTOCOL_VERSION,
  encodeFrame,
  readFrame,
  type Envelope,
  type ExtensionFrame,
  type Heartbeat,
  type HelloExtension,
  type HistoryReply,
  type InstanceUpdateRequest,
  type SessionEvent,
} from "@piswitch/protocol"

export const HEARTBEAT_INTERVAL_MS = 10_000

export type ExtensionHello = Omit<HelloExtension, "v" | "type" | "role" | "protocol">

export interface ExtensionConnectionOptions {
  server: string
  token: string
  hello: ExtensionHello
  heartbeatMs?: number
  /** A command the server relayed to this instance's socket. */
  onCommand?: (frame: Envelope) => void
  onLog?: (message: string) => void
  /**
   * A request the server relayed onto this socket (`history.page`,
   * `history.blob.get`, `completion.list`, `completion.query`). Answer it with
   * `reply` or `sendFrame`.
   */
  onRequest?: (frame: Envelope) => void
  /** The hello is on the wire, so the first frames may follow it. */
  onOpen?: () => void
}

interface WebSocketWithHeaders {
  new (url: string, options: { headers: Record<string, string> }): WebSocket
}

/** Turn the configured server base URL into the token-protected extension hop. */
export function extensionSocketUrl(server: string): string {
  const url = new URL(server)
  if (url.pathname === "" || url.pathname === "/") url.pathname = "/ext"
  return url.toString()
}

/**
 * One socket, one instance: the server binds the instance id at hello and does
 * not re-read it from later frames. No reconnect logic lives here (#17).
 */
export class ExtensionConnection {
  readonly #options: ExtensionConnectionOptions
  #socket: WebSocket | undefined
  #heartbeat: ReturnType<typeof setInterval> | undefined
  #closed = false

  constructor(options: ExtensionConnectionOptions) {
    this.#options = options
  }

  start(): void {
    if (this.#socket || this.#closed) return

    const SocketConstructor = WebSocket as unknown as WebSocketWithHeaders
    const socket = new SocketConstructor(extensionSocketUrl(this.#options.server), {
      headers: { Authorization: `Bearer ${this.#options.token}` },
    })
    this.#socket = socket

    socket.onopen = () => {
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
        if (socket.readyState === WebSocket.OPEN) socket.send(encodeFrame(heartbeat))
      }, interval)

      this.#options.onOpen?.()
    }

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return
      const read = readFrame(event.data)
      if (!read.ok) {
        this.#log(`unreadable frame from ${this.#options.server}: ${read.code}`)
        return
      }
      if (read.frame.type === "hello" && read.frame.ok === false) {
        this.#log(`server refused ${this.#options.hello.instanceId}: ${String(read.frame.code)}`)
        return
      }
      if (read.frame.type.startsWith("cmd.")) {
        this.#options.onCommand?.(read.frame)
        return
      }
      if (
        read.frame.type === "history.page" ||
        read.frame.type === "history.blob.get" ||
        read.frame.type === "completion.list" ||
        read.frame.type === "completion.query"
      ) {
        this.#options.onRequest?.(read.frame)
      }
    }

    socket.onerror = () => {
      this.#log(`connection error to ${this.#options.server}`)
    }

    socket.onclose = (event) => {
      this.#stopHeartbeat()
      if (!this.#closed && event.code !== 1000) {
        this.#log(`connection closed (${event.code} ${event.reason})`)
      }
    }
  }

  /** pi's session name changed; the server fans this out as `instance.updated`. */
  rename(name: string): void {
    if (!this.#socket || this.#socket.readyState !== WebSocket.OPEN) return
    const frame: InstanceUpdateRequest = {
      v: PROTOCOL_VERSION,
      type: "instance.updated",
      name,
    }
    this.#socket.send(encodeFrame(frame))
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
    if (!this.#socket || this.#socket.readyState !== WebSocket.OPEN) return
    this.#socket.send(encodeFrame(frame))
  }

  /** The answer to a relayed history request; the server stamps the instance id. */
  reply(reply: HistoryReply): void {
    this.sendFrame(reply)
  }

  /** Close cleanly, so the server skips stale and removes the instance now. */
  close(reason = "session_shutdown"): void {
    this.#closed = true
    this.#stopHeartbeat()
    const socket = this.#socket
    this.#socket = undefined
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close(1000, reason)
  }

  #stopHeartbeat(): void {
    if (this.#heartbeat) clearInterval(this.#heartbeat)
    this.#heartbeat = undefined
  }

  #log(message: string): void {
    if (this.#options.onLog) this.#options.onLog(message)
  }
}
