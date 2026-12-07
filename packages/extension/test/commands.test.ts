import { describe, expect, test } from "bun:test"
import type { Envelope } from "@piswitch/protocol"
import { CommandBridge, type CommandTarget, type PromptContent } from "../src/commands"

interface Harness {
  bridge: CommandBridge
  frames: Envelope[]
  prompts: Array<{ content: PromptContent; options: { deliverAs?: "steer" | "followUp"; expandPromptTemplates: boolean } }>
  markers: Array<{ customType: string; data: unknown }>
  aborts: number
  setStreaming(streaming: boolean): void
  setAcceptInput(accept: boolean): void
  /** The user entry pi persists after the message_end handler returns. */
  persistUserEntry(id: string): void
  runScheduled(): void
  stepScheduled(): void
  types(): string[]
  resPrompt(): Envelope[]
  queueFrames(): Envelope[]
}

function createHarness(options: { streaming?: boolean; acceptInput?: boolean } = {}): Harness {
  const frames: Envelope[] = []
  const tasks: Array<() => void> = []
  const prompts: Harness["prompts"] = []
  const markers: Harness["markers"] = []
  const entries: Array<{ id: string; parentId: string | null; role: string }> = []
  let leafId: string | null = null
  let streaming = options.streaming ?? false
  let acceptInput = options.acceptInput ?? true
  let aborts = 0
  let bridge: CommandBridge

  const target: CommandTarget = {
    isIdle: () => !streaming,
    sendUserMessage(content, promptOptions) {
      prompts.push({ content, options: promptOptions })
      // pi runs its input handlers synchronously before sendUserMessage returns.
      if (acceptInput) bridge.handleInput({ source: "extension" })
    },
    abort: () => {
      aborts += 1
    },
    appendEntry: (customType, data) => {
      markers.push({ customType, data })
    },
    leafId: () => leafId,
    userEntryAfter(previousLeafId) {
      const start = previousLeafId === null ? 0 : entries.findIndex((entry) => entry.id === previousLeafId) + 1
      return entries.slice(start).find((entry) => entry.role === "user")?.id
    },
  }

  bridge = new CommandBridge({
    target,
    send: (frame) => frames.push(frame as Envelope),
    schedule: (task) => tasks.push(task),
  })

  return {
    bridge,
    frames,
    prompts,
    markers,
    get aborts() {
      return aborts
    },
    setStreaming: (value) => {
      streaming = value
    },
    setAcceptInput: (value) => {
      acceptInput = value
    },
    persistUserEntry(id) {
      entries.push({ id, parentId: leafId, role: "user" })
      leafId = id
    },
    runScheduled() {
      while (tasks.length > 0) tasks.shift()!()
    },
    stepScheduled() {
      tasks.shift()?.()
    },
    types: () => frames.map((frame) => String(frame.type)),
    resPrompt: () => frames.filter((frame) => frame.type === "res.prompt"),
    queueFrames: () => frames.filter((frame) => frame.type === "session.queue"),
  }
}

function promptCommand(requestId: string, text: string, streamingBehavior?: "steer" | "followUp") {
  return {
    v: 1 as const,
    type: "cmd.prompt" as const,
    requestId,
    text,
    expand: true as const,
    ...(streamingBehavior ? { streamingBehavior } : {}),
  }
}

describe("commands from the browser", () => {
  test("an idle prompt starts a run and omits the streaming behavior", () => {
    const harness = createHarness()
    harness.bridge.handleFrame(promptCommand("r1", "run the tests"))
    harness.runScheduled()

    expect(harness.prompts).toEqual([
      { content: "run the tests", options: { expandPromptTemplates: true } },
    ])
    expect(harness.resPrompt()).toEqual([
      { v: 1, type: "res.prompt", requestId: "r1", ok: true, disposition: "started" },
    ])
    expect(harness.queueFrames()).toEqual([])
  })

  test("a streaming prompt defaults to steer and reports queued", () => {
    const harness = createHarness({ streaming: true })
    harness.bridge.handleFrame(promptCommand("r2", "correct course"))
    harness.runScheduled()

    expect(harness.prompts[0]).toEqual({
      content: "correct course",
      options: { deliverAs: "steer", expandPromptTemplates: true },
    })
    expect(harness.resPrompt()[0]).toMatchObject({ disposition: "queued" })
    expect(harness.queueFrames().at(-1)).toMatchObject({
      type: "session.queue",
      steering: ["correct course"],
      followUp: [],
    })
  })

  test("a streaming prompt can queue a follow-up instead", () => {
    const harness = createHarness({ streaming: true })
    harness.bridge.handleFrame(promptCommand("r3", "then run the tests", "followUp"))
    harness.runScheduled()

    expect(harness.prompts[0]?.options.deliverAs).toBe("followUp")
    expect(harness.queueFrames().at(-1)).toMatchObject({ steering: [], followUp: ["then run the tests"] })
  })

  test("images ride as pi's content parts in front of the text", () => {
    const harness = createHarness()
    harness.bridge.handleFrame({
      ...promptCommand("r4", "what is this?"),
      attachments: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }],
    })
    harness.runScheduled()

    expect(harness.prompts[0]?.content).toEqual([
      { type: "text", text: "what is this?" },
      { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
    ])
  })

  test("a prompt pi consumes as an extension command reports handled and leaves the queue empty", () => {
    const harness = createHarness({ streaming: true, acceptInput: false })
    harness.bridge.handleFrame(promptCommand("r5", "/some-command"))
    harness.runScheduled()

    expect(harness.resPrompt()[0]).toMatchObject({ disposition: "handled" })
    expect(harness.queueFrames().at(-1)).toMatchObject({ steering: [], followUp: [] })
  })

  test("abort stops the run and answers the request", () => {
    const harness = createHarness({ streaming: true })
    harness.bridge.handleFrame({ v: 1, type: "cmd.abort", requestId: "a1" })

    expect(harness.aborts).toBe(1)
    expect(harness.frames).toEqual([{ v: 1, type: "res.abort", requestId: "a1", ok: true }])
  })
})

describe("the origin marker", () => {
  test("it is written after the user entry exists and carries that entry id", () => {
    const harness = createHarness()
    harness.bridge.handleFrame(promptCommand("r6", "from the web"))
    harness.runScheduled()

    expect(harness.bridge.handleMessageEnd({ role: "user", content: "from the web" })).toEqual({ requestId: "r6" })
    expect(harness.markers).toEqual([])

    harness.persistUserEntry("entry-1")
    harness.runScheduled()

    expect(harness.markers).toEqual([
      { customType: "piswitch:origin", data: { requestId: "r6", origin: "web", entryId: "entry-1" } },
    ])
    // The marker is metadata, never a transcript record.
    expect(harness.types()).not.toContain("session.message")
  })

  test("it waits for an entry that becomes visible a macrotask later", () => {
    const harness = createHarness()
    harness.bridge.handleFrame(promptCommand("r7", "late entry"))
    harness.runScheduled()
    harness.bridge.handleMessageEnd({ role: "user", content: "late entry" })

    harness.stepScheduled()
    expect(harness.markers).toEqual([])

    harness.persistUserEntry("entry-late")
    harness.stepScheduled()
    expect(harness.markers).toEqual([
      { customType: "piswitch:origin", data: { requestId: "r7", origin: "web", entryId: "entry-late" } },
    ])
  })

  test("two queued prompts are marked in order with distinct entry ids", () => {
    const harness = createHarness({ streaming: true })
    harness.bridge.handleFrame(promptCommand("first", "first instruction", "steer"))
    harness.bridge.handleFrame(promptCommand("second", "second instruction", "followUp"))
    harness.runScheduled()

    expect(harness.bridge.handleMessageEnd({ role: "user", content: "first instruction" })).toEqual({
      requestId: "first",
    })
    harness.persistUserEntry("entry-first")

    expect(harness.bridge.handleMessageEnd({ role: "user", content: "second instruction" })).toEqual({
      requestId: "second",
    })
    harness.persistUserEntry("entry-second")

    harness.runScheduled()

    expect(harness.markers).toEqual([
      { customType: "piswitch:origin", data: { requestId: "first", origin: "web", entryId: "entry-first" } },
      { customType: "piswitch:origin", data: { requestId: "second", origin: "web", entryId: "entry-second" } },
    ])
  })

  test("a terminal prompt arriving between two web prompts is not marked", () => {
    const harness = createHarness({ streaming: true })
    harness.bridge.handleFrame(promptCommand("web-1", "steer left", "steer"))
    harness.runScheduled()

    expect(harness.bridge.handleMessageEnd({ role: "user", content: "typed at the terminal" })).toBeUndefined()
    expect(harness.bridge.handleMessageEnd({ role: "user", content: "steer left" })).toEqual({
      requestId: "web-1",
    })

    harness.persistUserEntry("entry-web")
    harness.runScheduled()
    expect(harness.markers).toHaveLength(1)
    expect(harness.markers[0]?.data).toMatchObject({ entryId: "entry-web" })
  })
})

describe("the live queue", () => {
  test("a delivered steer leaves the queue and a settled run clears follow-ups", () => {
    const harness = createHarness({ streaming: true })
    harness.bridge.handleFrame(promptCommand("s1", "steer now", "steer"))
    harness.bridge.handleFrame(promptCommand("f1", "then this", "followUp"))
    harness.runScheduled()

    expect(harness.queueFrames().at(-1)).toMatchObject({ steering: ["steer now"], followUp: ["then this"] })

    harness.bridge.handleMessageEnd({ role: "user", content: "steer now" })
    expect(harness.queueFrames().at(-1)).toMatchObject({ steering: [], followUp: ["then this"] })

    harness.bridge.handleSettled()
    expect(harness.queueFrames().at(-1)).toMatchObject({ steering: [], followUp: [] })
  })

  test("a queue that did not change is not re-sent", () => {
    const harness = createHarness({ streaming: true })
    harness.bridge.handleFrame(promptCommand("f2", "then this", "followUp"))
    harness.runScheduled()
    const before = harness.queueFrames().length

    harness.bridge.handleSettled()
    harness.bridge.handleSettled()
    expect(harness.queueFrames()).toHaveLength(before + 1)
  })
})
