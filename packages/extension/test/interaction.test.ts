import { describe, expect, test } from "bun:test"
import {
  AVAILABILITY_CHANNEL,
  INTERACTION_CHANNEL,
  PRESENCE_CHANNEL,
  PROBE_CHANNEL,
  type InteractionBusMessage,
} from "@piswitch/sdk"
import {
  checkWrite,
  pluginInteractionRequestEventSchema,
  pluginListPendingReplySchema,
  type Envelope,
  type InteractionRequestRecord,
} from "@piswitch/protocol"
import { InteractionBridge } from "../src/interaction"

interface Bus {
  emit(channel: string, data: unknown): void
  on(channel: string, handler: (data: unknown) => void): () => void
}

/** The pi bus, synchronous like the EventEmitter behind it. */
class ScriptedBus implements Bus {
  readonly #handlers = new Map<string, Set<(data: unknown) => void>>()

  emit(channel: string, data: unknown): void {
    for (const handler of [...(this.#handlers.get(channel) ?? [])]) handler(data)
  }

  on(channel: string, handler: (data: unknown) => void): () => void {
    const handlers = this.#handlers.get(channel) ?? new Set()
    handlers.add(handler)
    this.#handlers.set(channel, handlers)
    return () => handlers.delete(handler)
  }

  messages(channel: string): unknown[] {
    const seen: unknown[] = []
    this.on(channel, (data) => seen.push(data))
    return seen
  }
}

/** Collect every bus message on a channel, registered before anything is emitted. */
function watch(bus: ScriptedBus, channel: string): unknown[] {
  return bus.messages(channel)
}

interface Harness {
  bus: ScriptedBus
  bridge: InteractionBridge
  frames: Envelope[]
  start(): void
  shutdown(): void
  answer(frame: Envelope): void
  types(): string[]
}

function createHarness(): Harness {
  const bus = new ScriptedBus()
  const frames: Envelope[] = []
  let bridge: InteractionBridge

  const harness: Harness = {
    bus,
    get bridge() {
      return bridge
    },
    frames,
    start() {
      bridge.handleSessionStart()
    },
    shutdown() {
      bridge.handleSessionShutdown()
    },
    answer(frame) {
      bridge.handleAnswer(frame)
    },
    types: () => frames.map((frame) => String(frame.type)),
  }

  bridge = new InteractionBridge({
    events: bus,
    send: (frame) => frames.push(frame as Envelope),
  })

  return harness
}

/** What the web would send: an answer, or a cancel with no answer. */
function answerFrame(payload: Record<string, unknown>): Envelope {
  return { v: 1, type: "plugin.interaction.answer", payload }
}

const requestRecord: InteractionRequestRecord = {
  interactionId: "interaction-1",
  kind: "my-plugin:confirm",
  version: 1,
  payload: { message: "Allow this?" },
}

describe("relaying a plugin's request to the web", () => {
  test("a request frame carries the plugin's record whole", () => {
    const harness = createHarness()
    harness.start()

    harness.bus.emit(INTERACTION_CHANNEL, { type: "request", request: requestRecord } satisfies InteractionBusMessage)

    expect(harness.frames).toEqual([
      { v: 1, type: "plugin.interaction.request", payload: requestRecord },
    ])
    expect(checkWrite(pluginInteractionRequestEventSchema, harness.frames[0])).toBe(true)
  })

  test("a result and a closed frame are relayed with their records", () => {
    const harness = createHarness()
    harness.start()

    harness.bus.emit(INTERACTION_CHANNEL, {
      type: "result",
      result: { interactionId: "interaction-1", requestId: "attempt-1", ok: false, code: "invalid_answer", reason: "say more" },
    } satisfies InteractionBusMessage)
    harness.bus.emit(INTERACTION_CHANNEL, {
      type: "closed",
      closed: { interactionId: "interaction-1", resolution: "answered", source: "local" },
    } satisfies InteractionBusMessage)

    expect(harness.frames.map((frame) => frame.type)).toEqual([
      "plugin.interaction.result",
      "plugin.interaction.closed",
    ])
    expect(harness.frames[0]?.payload).toMatchObject({ ok: false, code: "invalid_answer", reason: "say more" })
    expect(harness.frames[1]?.payload).toEqual({
      interactionId: "interaction-1",
      resolution: "answered",
      source: "local",
    })
  })
})

describe("the cache of open requests", () => {
  test("a request is cached and a closed frame drops it", () => {
    const harness = createHarness()
    harness.start()

    harness.bus.emit(INTERACTION_CHANNEL, { type: "request", request: requestRecord } satisfies InteractionBusMessage)
    expect(harness.bridge.pending()).toEqual([requestRecord])

    harness.bus.emit(INTERACTION_CHANNEL, {
      type: "closed",
      closed: { interactionId: "interaction-1", resolution: "canceled", source: "remote" },
    } satisfies InteractionBusMessage)
    expect(harness.bridge.pending()).toEqual([])
  })

  test("listPending is answered from the cache, and a bare reply validates", () => {
    const harness = createHarness()
    harness.start()
    harness.bus.emit(INTERACTION_CHANNEL, { type: "request", request: requestRecord } satisfies InteractionBusMessage)

    const handled = harness.bridge.handleListPending(
      { v: 1, type: "plugin.listPending", requestId: "pending-1" },
      "pending-1",
    )
    expect(handled).toBe(true)
    expect(harness.frames.at(-1)).toEqual({
      v: 1,
      type: "plugin.listPending",
      requestId: "pending-1",
      ok: true,
      requests: [requestRecord],
    })
    expect(checkWrite(pluginListPendingReplySchema, harness.frames.at(-1))).toBe(true)
  })

  test("a second request with an open id is not cached twice", () => {
    const harness = createHarness()
    harness.start()

    harness.bus.emit(INTERACTION_CHANNEL, { type: "request", request: requestRecord } satisfies InteractionBusMessage)
    harness.bus.emit(INTERACTION_CHANNEL, { type: "request", request: requestRecord } satisfies InteractionBusMessage)
    expect(harness.bridge.pending()).toHaveLength(1)

    // A close we never saw open still leaves the cache consistent.
    harness.bus.emit(INTERACTION_CHANNEL, {
      type: "closed",
      closed: { interactionId: "never-seen", resolution: "aborted" },
    } satisfies InteractionBusMessage)
    expect(harness.bridge.pending()).toEqual([requestRecord])
  })

  test("the cache does not survive the session that owned it", () => {
    const harness = createHarness()
    harness.start()
    harness.bus.emit(INTERACTION_CHANNEL, { type: "request", request: requestRecord } satisfies InteractionBusMessage)

    harness.shutdown()
    expect(harness.bridge.pending()).toEqual([])
  })
})

describe("relaying the web's answer to the plugin", () => {
  test("an answer reaches the SDK with its interaction id and request id intact", () => {
    const harness = createHarness()
    const relayed = watch(harness.bus, INTERACTION_CHANNEL)
    harness.start()

    harness.answer(
      answerFrame({ interactionId: "interaction-1", requestId: "attempt-1", answer: { choice: "yes", note: "ship it" } }),
    )

    expect(relayed.at(-1)).toEqual({
      type: "answer",
      answer: { interactionId: "interaction-1", requestId: "attempt-1", answer: { choice: "yes", note: "ship it" } },
    })
  })

  test("a cancel is relayed with its flag and no answer", () => {
    const harness = createHarness()
    const relayed = watch(harness.bus, INTERACTION_CHANNEL)
    harness.start()

    harness.answer(answerFrame({ interactionId: "interaction-1", requestId: "attempt-2", cancel: true }))

    expect(relayed.at(-1)).toEqual({
      type: "answer",
      answer: { interactionId: "interaction-1", requestId: "attempt-2", cancel: true },
    })
  })

  test("a malformed answer is ignored instead of reaching the plugin", () => {
    const harness = createHarness()
    const relayed = watch(harness.bus, INTERACTION_CHANNEL)
    harness.start()

    harness.answer(answerFrame({ interactionId: "interaction-1" }))
    harness.answer({ v: 1, type: "plugin.interaction.answer" })
    expect(relayed).toEqual([])
  })

  test("an answer with no session bound is dropped", () => {
    const harness = createHarness()
    const relayed = watch(harness.bus, INTERACTION_CHANNEL)
    harness.answer(answerFrame({ interactionId: "interaction-1", requestId: "attempt-1", answer: "yes" }))
    expect(relayed).toEqual([])
  })
})

describe("availability and presence on the bus", () => {
  test("binding the session announces availability and answers a probe", () => {
    const harness = createHarness()
    const announcements = watch(harness.bus, AVAILABILITY_CHANNEL)
    harness.start()

    expect(announcements.at(-1)).toEqual({ available: true })
    harness.bus.emit(PROBE_CHANNEL, {})
    expect(announcements.at(-1)).toEqual({ available: true })
  })

  test("shutting the session down withdraws availability", () => {
    const harness = createHarness()
    const announcements = watch(harness.bus, AVAILABILITY_CHANNEL)
    harness.start()
    harness.shutdown()
    expect(announcements.at(-1)).toEqual({ available: false })
  })

  test("server presence becomes the bus's remote-client count", () => {
    const harness = createHarness()
    const presence = watch(harness.bus, PRESENCE_CHANNEL)
    harness.start()
    harness.bridge.handlePresence(2)
    expect(presence.at(-1)).toEqual({ remoteClients: 2 })
  })
})

describe("the pending flag the tree paints", () => {
  test("it is true while a request is open", () => {
    const harness = createHarness()
    const seen: boolean[] = []
    harness.bridge.onPendingChange((pending) => seen.push(pending))
    harness.start()
    seen.length = 0

    harness.bus.emit(INTERACTION_CHANNEL, { type: "request", request: requestRecord } satisfies InteractionBusMessage)
    harness.bus.emit(INTERACTION_CHANNEL, {
      type: "closed",
      closed: { interactionId: "interaction-1", resolution: "answered", source: "remote" },
    } satisfies InteractionBusMessage)

    expect(seen).toEqual([true, false])
  })
})
