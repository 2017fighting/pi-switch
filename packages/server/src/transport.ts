/**
 * The transport seam from #7: the server's fan-out and the extension hop see a
 * socket with an explicit compression flag, a queue-depth reading and a drain
 * handler. Bun's `ServerWebSocket` is handler-based (no `addEventListener`) and
 * its standard-looking `bufferedAmount` is undefined, so this is the only place
 * that knows the runtime's shape.
 */
export interface TransportSocket {
  send(data: string, options?: { compress?: boolean }): number
  getBufferedAmount(): number
  onDrain(handler: () => void): void
  close(code: number, reason?: string): void
}

export interface ServerTransportSocket extends TransportSocket {
  /** The server's `drain` handler dispatches here. */
  notifyDrain(): void
}

export function createServerTransport<Data>(
  socket: Bun.ServerWebSocket<Data>,
): ServerTransportSocket {
  const drainHandlers = new Set<() => void>()

  return {
    send(data, options = {}) {
      // `send` returns the bytes this call queued, which is the backpressure
      // signal; per-message deflate is opt-in, so the flag is always explicit.
      return socket.send(data, options.compress ?? true)
    },
    getBufferedAmount() {
      return socket.getBufferedAmount()
    },
    onDrain(handler) {
      drainHandlers.add(handler)
    },
    notifyDrain() {
      for (const handler of [...drainHandlers]) handler()
    },
    close(code, reason) {
      socket.close(code, reason)
    },
  }
}
