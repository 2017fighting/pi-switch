import { connect } from "node:net"
import { ChunkAssembler, encodeChunked, readIncoming, type Envelope, type ExtensionFrame } from "@piswitch/protocol"

export interface Peer {
  readonly socket: WebSocket
  readonly messages: Envelope[]
  waitFor<T extends Envelope = Envelope>(type: string, timeoutMs?: number): Promise<T>
  readonly closed: Promise<{ code: number; reason: string }>
  send(frame: ExtensionFrame): void
  /** A peer shutting down on purpose: close code 1000, so the server leaves immediately. */
  close(): void
  /** A peer whose socket was cut: no status code, so the server holds the instance stale first. */
  drop(): void
}

function frameText(data: unknown): string {
  if (typeof data === "string") return data
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data)
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data)
  return String(data)
}

/**
 * A real WebSocket client standing in for a browser or an extension. Frames
 * are queued so a test may await a delta that arrived before the await.
 */
export function openPeer(url: string, headers: Record<string, string>): Promise<Peer> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers } as unknown as string[])
    const messages: Envelope[] = []
    const assembler = new ChunkAssembler()
    const waiters: Array<{
      type: string
      resolve: (frame: Envelope) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }> = []
    let opened = false
    let resolveClosed: (value: { code: number; reason: string }) => void = () => {}
    const closed = new Promise<{ code: number; reason: string }>((done) => {
      resolveClosed = done
    })

    const failWaiters = (error: Error) => {
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.reject(error)
      }
    }

    const peer: Peer = {
      socket,
      messages,
      closed,
      waitFor<T extends Envelope = Envelope>(type: string, timeoutMs = 2000): Promise<T> {
        const queued = messages.findIndex((message) => message.type === type)
        if (queued >= 0) {
          const [frame] = messages.splice(queued, 1)
          return Promise.resolve(frame as T)
        }
        return new Promise<T>((done, fail) => {
          const timer = setTimeout(() => {
            const index = waiters.findIndex((waiter) => waiter.timer === timer)
            if (index >= 0) waiters.splice(index, 1)
            fail(new Error(`timed out waiting for ${type}; saw ${messages.map((m) => m.type).join(", ")}`))
          }, timeoutMs)
          waiters.push({ type, resolve: done as (frame: Envelope) => void, reject: fail, timer })
        })
      },
      send(frame: ExtensionFrame) {
        for (const piece of encodeChunked(frame)) socket.send(piece)
      },
      close() {
        socket.close(1000, "peer_closed")
      },
      drop() {
        // WHATWG close() without a code sends no status, which the server reports
        // as 1005: indistinguishable from a cut connection, exactly the case the
        // liveness state machine must not treat as a clean exit.
        socket.close()
      },
    }

    socket.onopen = () => {
      opened = true
      resolve(peer)
    }

    socket.onerror = () => {
      if (!opened) reject(new Error(`could not open ${url}`))
    }

    socket.onmessage = (event) => {
      const read = readIncoming(frameText(event.data), assembler)
      if (read === null || !read.ok) return
      const frame = read.frame
      const index = waiters.findIndex((waiter) => waiter.type === frame.type)
      if (index >= 0) {
        const [waiter] = waiters.splice(index, 1)
        clearTimeout(waiter.timer)
        waiter.resolve(frame)
      } else {
        messages.push(frame)
      }
    }

    socket.onclose = (event) => {
      resolveClosed({ code: event.code, reason: event.reason })
      failWaiters(new Error(`socket closed while waiting: ${event.code} ${event.reason}`))
    }
  })
}

/** Send a raw HTTP upgrade request so the test sees the pre-frame status code. */
export function rawUpgradeRequest(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1")
    let data = ""
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error("raw upgrade request timed out"))
    }, 2000)

    socket.on("connect", () => {
      const extra = Object.entries(headers)
        .map(([key, value]) => `${key}: ${value}\r\n`)
        .join("")
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          `Connection: Upgrade\r\n` +
          `Upgrade: websocket\r\n` +
          `Sec-WebSocket-Version: 13\r\n` +
          `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n` +
          extra +
          `\r\n`,
      )
    })

    socket.on("data", (chunk) => {
      data += chunk.toString("utf8")
      if (data.includes("\r\n\r\n")) {
        clearTimeout(timer)
        socket.destroy()
        resolve(data)
      }
    })

    socket.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}
