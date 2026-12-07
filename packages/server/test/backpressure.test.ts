import { describe, expect, test } from "bun:test"
import { FANOUT_PAUSE_BYTES, FanoutSocket, type FanoutTimers } from "../src/backpressure"
import type { TransportSocket } from "../src/transport"

/**
 * A browser that never drains: the test owns how many bytes are queued, so the
 * pause and drop paths are deterministic instead of racing a real socket.
 */
class FakeBrowser implements TransportSocket {
  readonly sent: string[] = []
  bufferedAmount = 0
  closed: { code: number; reason: string } | undefined
  readonly #drainHandlers = new Set<() => void>()

  send(data: string): number {
    this.sent.push(data)
    return this.bufferedAmount
  }

  getBufferedAmount(): number {
    return this.bufferedAmount
  }

  onDrain(handler: () => void): void {
    this.#drainHandlers.add(handler)
  }

  close(code: number, reason = ""): void {
    this.closed = { code, reason }
  }

  drain(): void {
    for (const handler of [...this.#drainHandlers]) handler()
  }
}

class ManualTimers implements FanoutTimers {
  handler: (() => void) | undefined
  readonly scheduled: number[] = []

  setTimeout(handler: () => void, ms: number): unknown {
    this.handler = handler
    this.scheduled.push(ms)
    return 1
  }

  clearTimeout(): void {
    this.handler = undefined
  }
}

const leave = (instanceId: string) => ({
  v: 1,
  type: "instance.left" as const,
  seq: 2,
  instanceId,
  reason: "gone",
})

describe("fan-out backpressure", () => {
  test("a browser above 4 MiB queued pauses, then resumes on drain", () => {
    const slow = new FakeBrowser()
    slow.bufferedAmount = FANOUT_PAUSE_BYTES + 1
    const gate = new FanoutSocket(slow)

    gate.send(leave("one"))
    gate.send(leave("two"))
    expect(gate.paused).toBe(true)
    expect(slow.sent).toHaveLength(1)

    slow.bufferedAmount = 0
    slow.drain()
    expect(gate.paused).toBe(false)
    expect(slow.sent).toHaveLength(2)
  })

  test("a paused browser still waiting after 30 s is dropped, not buffered", () => {
    const slow = new FakeBrowser()
    slow.bufferedAmount = FANOUT_PAUSE_BYTES + 1
    const timers = new ManualTimers()
    const dropped: string[] = []
    const gate = new FanoutSocket(slow, {
      timers,
      onDrop: () => dropped.push("dropped"),
    })

    gate.send(leave("one"))
    expect(gate.paused).toBe(true)
    expect(timers.scheduled).toEqual([30_000])
    expect(dropped).toEqual([])

    timers.handler?.()
    expect(dropped).toEqual(["dropped"])
    expect(slow.closed).toEqual({ code: 1013, reason: "subscriber_too_slow" })

    // Further fan-out is discarded rather than queued behind a dead socket.
    gate.send(leave("two"))
    expect(slow.sent).toHaveLength(1)
  })

  test("a drain before the limit keeps the browser and sends what waited", () => {
    const slow = new FakeBrowser()
    slow.bufferedAmount = FANOUT_PAUSE_BYTES + 1
    const timers = new ManualTimers()
    const dropped: string[] = []
    const gate = new FanoutSocket(slow, { timers, onDrop: () => dropped.push("dropped") })

    gate.send(leave("one"))
    gate.send(leave("two"))
    slow.bufferedAmount = 0
    slow.drain()

    expect(dropped).toEqual([])
    expect(timers.handler).toBeUndefined()
    expect(slow.sent.map((text) => (JSON.parse(text) as { instanceId: string }).instanceId)).toEqual([
      "one",
      "two",
    ])
  })

  test("one slow browser pauses while a second keeps receiving", () => {
    const slow = new FakeBrowser()
    slow.bufferedAmount = FANOUT_PAUSE_BYTES + 1
    const fast = new FakeBrowser()
    const slowGate = new FanoutSocket(slow)
    const fastGate = new FanoutSocket(fast)

    for (let index = 0; index < 5; index += 1) {
      slowGate.send(leave(`slow-${index}`))
      fastGate.send(leave(`fast-${index}`))
    }

    expect(slowGate.paused).toBe(true)
    expect(slow.sent).toHaveLength(1)
    expect(fastGate.paused).toBe(false)
    expect(fast.sent).toHaveLength(5)
  })

  test("a chunked frame is queued as its parts, not as one oversized send", () => {
    const browser = new FakeBrowser()
    const gate = new FanoutSocket(browser)
    gate.send({
      v: 1,
      type: "plugin.preview.render",
      payload: { text: "p".repeat(300_000) },
    } as never)

    expect(browser.sent.length).toBeGreaterThan(1)
    expect(JSON.parse(browser.sent[0]!).type).toBe("chunk.start")
  })
})
