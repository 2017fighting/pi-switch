import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import type { InteractionBusAnswer, InteractionBusMessage } from "@piswitch/sdk"
import { INTERACTION_CHANNEL, type Bus } from "@piswitch/sdk"

/** pi's shared bus, with the synchronous fan-out its EventEmitter gives it. */
export class ScriptedBus implements Bus {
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

/**
 * A pi that is only what the questionnaire touches: its bus, the events it emits
 * on (`rpiv:*`), and the tool it registers. `captured.emit` is the whole `rpiv:*`
 * conversation a listener would see.
 */
export interface ScriptedPi {
  pi: ExtensionAPI
  bus: ScriptedBus
  emitted: Array<{ channel: string; data: unknown }>
  tool: RegisteredTool
  startSession(mode?: string): void
}

interface RegisteredTool {
  execute(...args: unknown[]): Promise<unknown>
}

export function scriptedPi(): ScriptedPi {
  const bus = new ScriptedBus()
  const emitted: Array<{ channel: string; data: unknown }> = []
  const starts: Array<(mode: string) => void> = []
  let tool: RegisteredTool | undefined

  const pi = {
    events: {
      emit(channel: string, data: unknown) {
        emitted.push({ channel, data })
        bus.emit(channel, data)
      },
      on: (channel: string, handler: (data: unknown) => void) => bus.on(channel, handler),
    },
    on(event: string, handler: (event: unknown, ctx: { mode: string }) => void) {
      if (event === "session_start") starts.push((mode) => handler({ reason: "startup" }, { mode }))
      return () => {}
    },
    registerTool(definition: RegisteredTool) {
      tool = definition
    },
    getActiveTools: () => [],
    setActiveTools() {},
    registerCommand() {},
    getSessionName: () => "questionnaire",
  } as unknown as ExtensionAPI

  return {
    pi,
    bus,
    emitted,
    get tool() {
      if (!tool) throw new Error("the questionnaire tool was not registered")
      return tool
    },
    startSession: (mode = "tui") => {
      for (const start of starts) start(mode)
    },
  }
}

/** The extension side of the bus: it names the records it saw and can answer one. */
export interface ExtensionPeer {
  requests: Array<Record<string, unknown>>
  results: Array<Record<string, unknown>>
  closed: Array<Record<string, unknown>>
  answer(answer: Omit<InteractionBusAnswer, "requestId"> & { requestId?: string }): void
  announce(available: boolean): void
}

/**
 * The extension side of the bus. `answersProbes: false` models a pi with no
 * pi-switch extension at all: the peer still records what reached the bus, but
 * nothing announces availability and nothing answers the SDK's probe.
 */
export function scriptedExtension(bus: ScriptedBus, options: { answersProbes?: boolean } = {}): ExtensionPeer {
  const peer: ExtensionPeer = {
    requests: [],
    results: [],
    closed: [],
    answer(answer) {
      bus.emit(INTERACTION_CHANNEL, {
        type: "answer",
        answer: { requestId: `attempt-${peer.results.length + peer.closed.length + 1}`, ...answer },
      } satisfies InteractionBusMessage)
    },
    announce(available) {
      bus.emit("piswitch:availability", { available })
    },
  }

  bus.on(INTERACTION_CHANNEL, (data) => {
    const message = data as InteractionBusMessage
    if (message.type === "request") peer.requests.push(message.request as unknown as Record<string, unknown>)
    if (message.type === "result") peer.results.push(message.result as unknown as Record<string, unknown>)
    if (message.type === "closed") peer.closed.push(message.closed as unknown as Record<string, unknown>)
  })
  if (options.answersProbes !== false) bus.on("piswitch:probe", () => peer.announce(true))

  return peer
}
