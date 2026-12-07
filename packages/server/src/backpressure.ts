import {
  encodeChunked,
  type CommandFrame,
  type PluginRelay,
  type RelayedRequest,
  type ServerFrame,
} from "@piswitch/protocol"
import type { HubClient } from "./hub"
import type { TransportSocket } from "./transport"

/** Fan-out pauses for a browser whose socket has more than this queued. */
export const FANOUT_PAUSE_BYTES = 4 * 1024 * 1024

/** A browser that has not drained for this long is disconnected. */
export const FANOUT_DROP_AFTER_MS = 30_000

/** WebSocket "try again later": the browser reconnects and re-snapshots. */
export const SUBSCRIBER_TOO_SLOW_CLOSE_CODE = 1013

export interface FanoutTimers {
  setTimeout(handler: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface FanoutSocketOptions {
  pauseAfterBytes?: number
  dropAfterMs?: number
  timers?: FanoutTimers
  /** Called once when the subscriber is dropped, so the hub can unsubscribe it. */
  onDrop?: () => void
}

const defaultTimers: FanoutTimers = {
  setTimeout: (handler, ms) => setTimeout(handler, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/**
 * One web subscriber's outbox. Frames are chunked here as well, because a slow
 * browser must not turn one large frame into an unbounded `send` burst. While
 * the socket's queue is above the pause threshold the outbox waits for `drain`;
 * if it never comes the subscriber is closed instead of buffered forever.
 */
export class FanoutSocket implements HubClient {
  readonly #transport: TransportSocket
  readonly #pauseAfterBytes: number
  readonly #dropAfterMs: number
  readonly #timers: FanoutTimers
  readonly #onDrop: (() => void) | undefined

  #outbox: string[] = []
  #paused = false
  #closed = false
  #dropTimer: unknown

  constructor(transport: TransportSocket, options: FanoutSocketOptions = {}) {
    this.#transport = transport
    this.#pauseAfterBytes = options.pauseAfterBytes ?? FANOUT_PAUSE_BYTES
    this.#dropAfterMs = options.dropAfterMs ?? FANOUT_DROP_AFTER_MS
    this.#timers = options.timers ?? defaultTimers
    this.#onDrop = options.onDrop
    transport.onDrain(() => this.#resume())
  }

  get paused(): boolean {
    return this.#paused
  }

  send(frame: ServerFrame | CommandFrame | RelayedRequest | PluginRelay): void {
    if (this.#closed) return
    this.#outbox.push(...encodeChunked(frame))
    this.#flush()
  }

  #flush(): void {
    if (this.#paused || this.#closed) return

    while (this.#outbox.length > 0) {
      const piece = this.#outbox[0]!
      this.#outbox.shift()
      try {
        this.#transport.send(piece, { compress: true })
      } catch {
        this.#outbox.length = 0
        this.#drop()
        return
      }

      if (this.#transport.getBufferedAmount() > this.#pauseAfterBytes) {
        this.#pause()
        return
      }
    }
  }

  #pause(): void {
    if (this.#paused || this.#closed) return
    this.#paused = true
    this.#dropTimer = this.#timers.setTimeout(() => this.#drop(), this.#dropAfterMs)
  }

  #resume(): void {
    if (!this.#paused || this.#closed) return
    this.#paused = false
    this.#timers.clearTimeout(this.#dropTimer)
    this.#dropTimer = undefined
    this.#flush()
  }

  #drop(): void {
    if (this.#closed) return
    this.#closed = true
    this.#paused = false
    this.#outbox.length = 0
    if (this.#dropTimer !== undefined) this.#timers.clearTimeout(this.#dropTimer)
    this.#dropTimer = undefined
    this.#onDrop?.()
    try {
      this.#transport.close(SUBSCRIBER_TOO_SLOW_CLOSE_CODE, "subscriber_too_slow")
    } catch {
      // Already gone; the hub has been told through onDrop.
    }
  }
}
