import { describe, expect, test } from "bun:test"
import type { InteractionAnswerRecord, InteractionClosedRecord, InteractionRequestRecord, InteractionResultRecord } from "@piswitch/protocol"
import {
  AVAILABILITY_CHANNEL,
  INTERACTION_CHANNEL,
  PRESENCE_CHANNEL,
  PROBE_CHANNEL,
  type Bus,
  type InteractionBusMessage,
} from "../src/bus"
import { createPiSwitch, type PiSwitch, type PiSwitchHost } from "../src/index"

/** pi's shared bus, with the synchronous fan-out its EventEmitter gives it. */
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
}

/** A pi that is only its bus and its session lifecycle, which is all the SDK uses. */
function scriptedPi(bus: Bus, mode = "tui"): { host: PiSwitchHost; start(mode?: string): void; shutdown(): void } {
  const starts: Array<(mode: string) => void> = []
  const stops: Array<() => void> = []
  const host: PiSwitchHost = {
    events: bus,
    on(event: "session_start" | "session_shutdown", handler: (event: { reason: string }, ctx: { mode: string }) => void) {
      if (event === "session_start") {
        starts.push((mode) => handler({ reason: "startup" }, { mode }))
      } else {
        stops.push(() => handler({ reason: "quit" }, { mode: "tui" }))
      }
      return () => {}
    },
  }
  return {
    host,
    start: (reported = mode) => {
      for (const start of starts) start(reported)
    },
    shutdown: () => {
      for (const stop of stops) stop()
    },
  }
}

interface ExtensionPeer {
  requests: InteractionRequestRecord[]
  results: InteractionResultRecord[]
  closed: InteractionClosedRecord[]
  probes: number
  answer(answer: Omit<InteractionAnswerRecord, "requestId"> & { requestId?: string }): void
  announce(available: boolean): void
  presence(remoteClients: number): void
}

/** The extension side of the bus, scripted: it names the requests it saw and nothing more. */
function scriptedExtension(bus: Bus): ExtensionPeer {
  const peer: ExtensionPeer = {
    requests: [],
    results: [],
    closed: [],
    probes: 0,
    answer(answer) {
      bus.emit(INTERACTION_CHANNEL, {
        type: "answer",
        answer: { requestId: `attempt-${peer.results.length + peer.closed.length + 1}`, ...answer },
      } satisfies InteractionBusMessage)
    },
    announce(available) {
      bus.emit(AVAILABILITY_CHANNEL, { available })
    },
    presence(remoteClients) {
      bus.emit(PRESENCE_CHANNEL, { remoteClients })
    },
  }

  bus.on(INTERACTION_CHANNEL, (data) => {
    const message = data as InteractionBusMessage
    if (message.type === "request") peer.requests.push(message.request)
    if (message.type === "result") peer.results.push(message.result)
    if (message.type === "closed") peer.closed.push(message.closed)
  })
  bus.on(PROBE_CHANNEL, () => {
    peer.probes += 1
    peer.announce(true)
  })

  return peer
}

function setup(options: { mode?: string; probeTimeoutMs?: number; mint?: () => string } = {}) {
  const bus = new ScriptedBus()
  const pi = scriptedPi(bus, options.mode ?? "tui")
  const peer = scriptedExtension(bus)
  let counter = 0
  const sdk = createPiSwitch(pi.host, {
    probeTimeoutMs: options.probeTimeoutMs ?? 5,
    mintInteractionId: options.mint ?? (() => `interaction-${(counter += 1)}`),
  })
  pi.start(options.mode ?? "tui")
  return { bus, pi, peer, sdk }
}

const ask = (overrides: Record<string, unknown> = {}) => ({
  kind: "my-plugin:confirm",
  version: 1,
  payload: { message: "Allow this?" },
  ...overrides,
})

/** The bus fan-out is synchronous; an answer the SDK validates is not. */
const tick = () => Bun.sleep(2)

describe("asking on the bus", () => {
  test("a request carries the plugin's kind, version and untouched payload", async () => {
    const { peer, sdk } = setup()
    const handle = sdk.interaction.ask(ask({ payload: { message: "Allow?", nested: { list: [1, 2] } } }))
    await Bun.sleep(1)

    expect(handle.interactionId).toBe("interaction-1")
    expect(peer.requests).toEqual([
      {
        interactionId: "interaction-1",
        kind: "my-plugin:confirm",
        version: 1,
        payload: { message: "Allow?", nested: { list: [1, 2] } },
      },
    ])
  })

  test("the first answer wins and settles with the window that sent it", async () => {
    const { peer, sdk } = setup()
    const handle = sdk.interaction.ask(ask())
    await Bun.sleep(1)

    peer.answer({ interactionId: handle.interactionId, answer: "yes" })
    expect(await handle.settled).toEqual({ ok: true, answer: "yes", source: "remote" })
    expect(peer.results.at(-1)).toMatchObject({ ok: true })

    // A second answer is refused as not found and changes nothing.
    peer.answer({ interactionId: handle.interactionId, answer: "no" })
    expect(peer.results.at(-1)).toMatchObject({ ok: false, code: "not_found" })
    expect(await handle.settled).toEqual({ ok: true, answer: "yes", source: "remote" })
  })

  test("a validate rejection keeps the card open with the reason and settles nothing", async () => {
    const { peer, sdk } = setup()
    const handle = sdk.interaction.ask(
      ask({
        validate: (answer) =>
          answer === "yes" ? { ok: true } : { ok: false, code: "invalid_answer", reason: "answer yes or no" },
      }),
    )
    await Bun.sleep(1)

    peer.answer({ interactionId: handle.interactionId, answer: "maybe" })
    await tick()
    expect(peer.results.at(-1)).toMatchObject({
      interactionId: handle.interactionId,
      ok: false,
      code: "invalid_answer",
      reason: "answer yes or no",
    })

    let settled = false
    void handle.settled.then(() => {
      settled = true
    })
    await tick()
    expect(settled).toBe(false)

    peer.answer({ interactionId: handle.interactionId, answer: "yes" })
    expect(await handle.settled).toEqual({ ok: true, answer: "yes", source: "remote" })
  })

  test("a cancel is an accepted attempt that closes the interaction as canceled", async () => {
    const { peer, sdk } = setup()
    const handle = sdk.interaction.ask(ask())
    await Bun.sleep(1)

    peer.answer({ interactionId: handle.interactionId, answer: undefined, cancel: true })
    await tick()
    expect(peer.results.at(-1)).toMatchObject({ ok: true })
    expect(await handle.settled).toEqual({ ok: false, resolution: "canceled", source: "remote" })
  })

  test("a duplicate open id is refused instead of replacing the question", async () => {
    const { peer, sdk } = setup({
      mint: (() => {
        let next = 0
        return () => (next++ === 0 ? "interaction-1" : "interaction-1")
      })(),
    })
    const first = sdk.interaction.ask(ask())
    const second = sdk.interaction.ask(ask())
    await Bun.sleep(1)

    expect(second.interactionId).toBe("interaction-1")
    expect(await second.settled).toEqual({ ok: false, resolution: "aborted", code: "duplicate_id" })
    // Only the first question reached the bus, and it is still open.
    expect(peer.requests).toHaveLength(1)

    peer.answer({ interactionId: first.interactionId, answer: "yes" })
    expect(await first.settled).toEqual({ ok: true, answer: "yes", source: "remote" })
  })

  test("the closed frame is emitted once, from the close the plugin calls", async () => {
    const { peer, sdk } = setup()
    const handle = sdk.interaction.ask(ask())
    await Bun.sleep(1)

    peer.answer({ interactionId: handle.interactionId, answer: "yes" })
    const settled = await handle.settled
    handle.close(settled.ok ? "answered" : settled.resolution, { source: settled.source })
    handle.close("answered", { source: "local" })

    expect(peer.closed).toEqual([{ interactionId: handle.interactionId, resolution: "answered", source: "remote" }])
  })

  test("a close with no answer settles as the plugin said and reports its window", async () => {
    const { sdk } = setup()
    const handle = sdk.interaction.ask(ask())
    await Bun.sleep(1)

    handle.close("aborted", { source: "local" })
    expect(await handle.settled).toEqual({ ok: false, resolution: "aborted", source: "local" })
  })
})

describe("availability", () => {
  test("is a live probe: a plugin loaded before the extension works once it arrives", async () => {
    const bus = new ScriptedBus()
    const pi = scriptedPi(bus)
    const sdk = createPiSwitch(pi.host, { probeTimeoutMs: 5 })
    expect(sdk.available).toBe(false)

    pi.start()
    expect(sdk.available).toBe(false)

    const peer = scriptedExtension(bus)
    peer.announce(true)
    expect(sdk.available).toBe(true)

    const handle = sdk.interaction.ask(ask())
    await Bun.sleep(1)
    expect(peer.requests).toHaveLength(1)
    peer.answer({ interactionId: handle.interactionId, answer: "yes" })
    expect(await handle.settled).toMatchObject({ ok: true })
  })

  test("an ask made before the extension announced probes the bus and still works", async () => {
    const bus = new ScriptedBus()
    const pi = scriptedPi(bus)
    // The extension is on the bus but has not announced yet: it answers the probe.
    const peer = scriptedExtension(bus)
    const sdk = createPiSwitch(pi.host, { probeTimeoutMs: 20 })
    pi.start()

    const handle = sdk.interaction.ask(ask())
    await Bun.sleep(2)
    expect(peer.probes).toBe(1)
    expect(peer.requests).toHaveLength(1)
    peer.answer({ interactionId: handle.interactionId, answer: "yes" })
    expect(await handle.settled).toMatchObject({ ok: true })
  })

  test("with no extension at all the ask fails immediately with unsupported", async () => {
    const bus = new ScriptedBus()
    const pi = scriptedPi(bus)
    const sdk = createPiSwitch(pi.host, { probeTimeoutMs: 5 })
    pi.start()

    const handle = sdk.interaction.ask(ask())
    expect(await handle.settled).toEqual({ ok: false, resolution: "aborted", code: "unsupported" })
  })

  test("a session the extension cannot serve refuses with unsupported_bus and emits nothing", async () => {
    const bus = new ScriptedBus()
    const pi = scriptedPi(bus)
    const peer = scriptedExtension(bus)
    peer.announce(true)
    const sdk = createPiSwitch(pi.host, { probeTimeoutMs: 5 })
    pi.start("print")

    const handle = sdk.interaction.ask(ask())
    expect(await handle.settled).toEqual({ ok: false, resolution: "aborted", code: "unsupported_bus" })
    await Bun.sleep(1)
    expect(peer.probes).toBe(0)
    expect(peer.requests).toHaveLength(0)
  })

  test("a closed extension is no longer available", async () => {
    const bus = new ScriptedBus()
    const pi = scriptedPi(bus)
    const peer = scriptedExtension(bus)
    const sdk = createPiSwitch(pi.host, { probeTimeoutMs: 5 })
    pi.start()

    peer.announce(true)
    expect(sdk.available).toBe(true)

    peer.announce(false)
    expect(sdk.available).toBe(false)
  })
})

describe("presence", () => {
  test("hasRemoteClient follows the presence count and is false until one is announced", () => {
    const { peer, sdk } = setup()
    expect(sdk.hasRemoteClient()).toBe(false)

    peer.presence(2)
    expect(sdk.hasRemoteClient()).toBe(true)

    peer.presence(0)
    expect(sdk.hasRemoteClient()).toBe(false)
  })
})

describe("the SDK's own surface", () => {
  test("it exposes available, hasRemoteClient and interaction, and nothing else", () => {
    const { sdk } = setup()
    const surface: PiSwitch = sdk
    expect(typeof surface.hasRemoteClient).toBe("function")
    expect(typeof surface.interaction.ask).toBe("function")
    expect(Object.keys(surface).sort()).toEqual(["available", "hasRemoteClient", "interaction"])
  })
})
