import { describe, expect, test } from "bun:test"
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent"
import { QUESTIONNAIRE_KIND } from "../answer.ts"
import { registerAskUserQuestionTool } from "../ask-user-question.ts"
import type { QuestionnaireResult } from "../tool/types.ts"
import { answerPayload, goodAnswer, questions } from "./fixtures.ts"
import { scriptedExtension, scriptedPi, type ExtensionPeer, type ScriptedPi } from "./support.ts"

const params = { questions: [questions[0]!] }

/** A questionnaire the test answers from the terminal, without mounting the real TUI. */
function terminalAnswer(result: QuestionnaireResult | undefined): ExtensionToolContext {
  return {
    hasUI: true,
    mode: "tui",
    cwd: "/tmp/questionnaire-cwd",
    isProjectTrusted: () => false,
    ui: {
      custom: async () => result,
      notify: () => {},
      onTerminalInput: () => () => {},
    },
  } as unknown as ExtensionToolContext
}

/** A terminal that must never be reached: a mount here is the failure under test. */
function noDialog(): ExtensionToolContext {
  const ctx = terminalAnswer(undefined)
  ;(ctx.ui as unknown as { custom: () => never }).custom = () => {
    throw new Error("the terminal dialog mounted although the web had already answered")
  }
  return ctx
}

function register(options: { extension?: boolean } = {}): { scripted: ScriptedPi; peer: ExtensionPeer } {
  const scripted = scriptedPi()
  const withExtension = options.extension !== false
  const peer = scriptedExtension(scripted.bus, { answersProbes: withExtension })
  if (withExtension) peer.announce(true)
  registerAskUserQuestionTool(scripted.pi)
  scripted.startSession()
  return { scripted, peer }
}

function run(scripted: ScriptedPi, ctx: ExtensionToolContext) {
  return scripted.tool.execute("call-1", params, undefined, undefined, ctx) as Promise<{
    content: Array<{ text: string }>
    details: Record<string, unknown>
  }>
}

describe("with no pi-switch extension loaded", () => {
  test("the plugin falls through to the terminal dialog and answers exactly as before", async () => {
    const { scripted, peer } = register({ extension: false })

    const result = await run(scripted, terminalAnswer(goodAnswer))

    expect(result.content[0]!.text).toContain("User has answered your questions:")
    expect(result.details).toMatchObject({ answers: [goodAnswer.answers[0]], cancelled: false })
    // The SDK's probe found nobody, so nothing was put to the web and no close is owed.
    await Bun.sleep(50)
    expect(peer.requests).toHaveLength(0)
    expect(peer.closed).toHaveLength(0)
  })

  test("the `rpiv:*` events are unchanged: prompt first, then the blocked pair", async () => {
    const { scripted } = register({ extension: false })
    await run(scripted, terminalAnswer(goodAnswer))

    const channels = scripted.emitted.map((entry) => entry.channel)
    expect(channels[0]).toBe("rpiv:ask-user:prompt")
    expect(channels).toContain("rpiv:ask-user:blocked")
    expect(scripted.emitted[0]!.data).toEqual({
      toolCallId: "call-1",
      questions: [
        {
          question: "Which colour?",
          header: "Colour",
          multiSelect: false,
          options: [
            { label: "Red", description: "warm", hasPreview: false },
            { label: "Blue", description: "cool", hasPreview: true },
          ],
        },
      ],
    })
  })
})

describe("an RPC host", () => {
  test("answers through its own dialogs: the web is not offered a question it could not dismiss", async () => {
    const { scripted, peer } = register()
    // The dialog primitives an ACP host exposes: the walker answers from these.
    const ctx = terminalAnswer(undefined)
    ;(ctx as unknown as { mode: string }).mode = "rpc"
    ;(ctx.ui as unknown as { select: unknown }).select = async () => "1. Red — warm"
    ;(ctx.ui as unknown as { input: unknown }).input = async () => undefined

    const result = await run(scripted, ctx)
    await Bun.sleep(1)

    expect(result.details).toMatchObject({ cancelled: false, answers: [{ answer: "Red" }] })
    expect(peer.requests).toHaveLength(0)
    expect(peer.closed).toHaveLength(0)
  })
})

describe("with a pi-switch extension on the bus", () => {
  test("the questionnaire is put to the web with its previews inline", async () => {
    const { scripted, peer } = register()

    await run(scripted, terminalAnswer(goodAnswer))
    await Bun.sleep(1)

    expect(peer.requests).toHaveLength(1)
    expect(peer.requests[0]).toMatchObject({ kind: QUESTIONNAIRE_KIND, version: 1 })
    const payload = peer.requests[0]!.payload as { questions: Array<Record<string, unknown>> }
    expect(payload.questions[0]!.options).toEqual([
      { label: "Red", description: "warm" },
      { label: "Blue", description: "cool", preview: "```\n#0000ff\n```" },
    ])
  })

  test("an answer from the web settles the call and dismisses the terminal dialog", async () => {
    const { scripted, peer } = register()

    // The browser answers the moment the request is on the bus, before the terminal
    // dialog has finished loading — so the dialog must never mount at all.
    const answered = new Promise<void>((resolve) => {
      scripted.bus.on("piswitch:interaction", (data) => {
        const message = data as { type?: string; request?: { interactionId?: string } }
        if (message.type !== "request" || !message.request?.interactionId) return
        peer.answer({ interactionId: message.request.interactionId, answer: answerPayload })
        resolve()
      })
    })

    const pending = run(scripted, noDialog())
    await answered
    const result = await pending

    expect(result.content[0]!.text).toContain("Blue")
    expect(peer.results.at(-1)).toMatchObject({ ok: true })
    expect(peer.closed).toHaveLength(1)
    expect(peer.closed[0]).toMatchObject({ resolution: "answered", source: "remote" })
  })

  test("a local answer first wins, and the web card closes naming the terminal", async () => {
    const { scripted, peer } = register()

    // The terminal window answering through the inbound event is the same gate the
    // dialog's own `done` uses: whatever settles locally first owns the close.
    const answered = new Promise<void>((resolve) => {
      scripted.bus.on("rpiv:ask-user:prompt", () => {
        scripted.pi.events.emit("rpiv:ask-user:answer", { toolCallId: "call-1", answers: answerPayload.answers })
        resolve()
      })
    })

    const pending = run(scripted, noDialog())
    await answered
    const result = await pending
    await Bun.sleep(1)

    expect(result.content[0]!.text).toContain("Blue")
    expect(peer.closed).toHaveLength(1)
    expect(peer.closed[0]).toMatchObject({ resolution: "answered", source: "local" })
  })
})
