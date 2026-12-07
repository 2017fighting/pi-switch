import { describe, expect, test } from "bun:test"
import { createPiSwitch, type PiSwitch } from "@piswitch/sdk"
import { OpenQuestionnaire } from "../answer-channel.ts"
import { QUESTIONNAIRE_KIND, QUESTIONNAIRE_VERSION } from "../answer.ts"
import { askRemotely } from "../remote-answer.ts"
import { answerPayload, goodAnswer, questions } from "./fixtures.ts"
import { scriptedPi, scriptedExtension, type ExtensionPeer } from "./support.ts"

const params = { questions }

interface Harness {
  sdk: PiSwitch
  peer: ExtensionPeer
  /** A questionnaire opened exactly as `execute()` opens it. */
  open(): OpenQuestionnaire
  /** The bus fan-out is synchronous; the SDK's validate and its availability probe are not. */
  tick(): Promise<void>
}

function harness(options: { withExtension?: boolean } = {}): Harness {
  const scripted = scriptedPi()
  const sdk = createPiSwitch(scripted.pi, { probeTimeoutMs: 5 })
  scripted.startSession()
  const withExtension = options.withExtension !== false
  const peer = scriptedExtension(scripted.bus, { answersProbes: withExtension })
  if (withExtension) peer.announce(true)

  return {
    sdk,
    peer,
    open: () => new OpenQuestionnaire("call-1", questions, "tui"),
    tick: () => Bun.sleep(10),
  }
}

describe("asking the web", () => {
  test("the request names the questionnaire, carries the previews inline and the answer schema", async () => {
    const h = harness()
    const open = h.open()
    askRemotely(h.sdk, params, open)
    await Bun.sleep(1)

    expect(h.peer.requests).toHaveLength(1)
    expect(h.peer.requests[0]).toMatchObject({
      kind: QUESTIONNAIRE_KIND,
      version: QUESTIONNAIRE_VERSION,
    })
    expect(h.peer.requests[0]!.payload).toEqual({
      questions: [
        {
          question: "Which colour?",
          header: "Colour",
          multiSelect: false,
          options: [
            { label: "Red", description: "warm" },
            { label: "Blue", description: "cool", preview: "```\n#0000ff\n```" },
          ],
        },
      ],
    })
  })

  test("a browser's answer settles the questionnaire as remote and closes as answered", async () => {
    const h = harness()
    const open = h.open()
    const remote = askRemotely(h.sdk, params, open)
    await Bun.sleep(1)

    h.peer.answer({ interactionId: String(h.peer.requests[0]!.interactionId), answer: answerPayload })
    await h.tick()

    expect(open.settled).toEqual(goodAnswer)
    expect(open.source).toBe("remote")
    expect(h.peer.results.at(-1)).toMatchObject({ ok: true })

    remote.close()
    expect(h.peer.closed).toEqual([
      { interactionId: h.peer.requests[0]!.interactionId, resolution: "answered", source: "remote" },
    ])
  })

  test("an answer the questions do not fit is refused with the reason and leaves the card open", async () => {
    const h = harness()
    const open = h.open()
    askRemotely(h.sdk, params, open)
    await Bun.sleep(1)

    h.peer.answer({
      interactionId: String(h.peer.requests[0]!.interactionId),
      answer: { answers: [{ questionIndex: 0, optionIndexes: [7] }] },
    })
    await h.tick()

    expect(open.settled).toBeUndefined()
    expect(h.peer.results.at(-1)).toMatchObject({ ok: false, code: "invalid_answer" })
    expect(String(h.peer.results.at(-1)!.reason)).toContain("option index 7 out of range")

    // The card is still open, so a fitting answer is still accepted.
    h.peer.answer({ interactionId: String(h.peer.requests[0]!.interactionId), answer: answerPayload })
    await h.tick()
    expect(open.settled).toEqual(goodAnswer)
  })

  test("a terminal answer that lands first wins, and the browser is told the card is gone", async () => {
    const h = harness()
    const open = h.open()
    const remote = askRemotely(h.sdk, params, open)
    await Bun.sleep(1)

    // The terminal dialog settles first.
    expect(open.settle({ answers: [], cancelled: true }, "local")).toBe(true)

    h.peer.answer({ interactionId: String(h.peer.requests[0]!.interactionId), answer: answerPayload })
    await h.tick()

    expect(open.source).toBe("local")
    expect(h.peer.results.at(-1)).toMatchObject({ ok: false, code: "not_found" })

    remote.close()
    expect(h.peer.closed).toEqual([
      { interactionId: h.peer.requests[0]!.interactionId, resolution: "canceled", source: "local" },
    ])
  })

  test("a browser's cancel declines the questionnaire through the same gate", async () => {
    const h = harness()
    const open = h.open()
    const remote = askRemotely(h.sdk, params, open)
    await Bun.sleep(1)

    h.peer.answer({
      interactionId: String(h.peer.requests[0]!.interactionId),
      answer: undefined,
      cancel: true,
    })
    await h.tick()

    expect(open.settled).toEqual({ answers: [], cancelled: true })
    expect(open.source).toBe("remote")

    remote.close()
    expect(h.peer.closed).toEqual([
      { interactionId: h.peer.requests[0]!.interactionId, resolution: "canceled", source: "remote" },
    ])
  })

  test("a questionnaire nobody answered closes as aborted, so the card leaves every window", async () => {
    // The questioner gave up before any window answered: the card is on screen and
    // has to leave it, so the plugin owns a close even with no answer to name.
    const h = harness()
    const open = new OpenQuestionnaire("call-1", questions, "tui")
    const remote = askRemotely(h.sdk, params, open, 0)
    await Bun.sleep(1)

    remote.close()
    await Bun.sleep(1)
    expect(h.peer.closed).toEqual([
      { interactionId: h.peer.requests[0]!.interactionId, resolution: "aborted" },
    ])
  })
})

/**
 * The standalone promise: with no pi-switch extension on the bus the ask is
 * settled `unsupported` by the SDK before it is emitted, so nothing is on the
 * web to close and the terminal path runs exactly as it did before this fork.
 */
describe("with no pi-switch extension loaded", () => {
  test("the ask settles unsupported and never reaches the bus", async () => {
    const h = harness({ withExtension: false })
    const open = h.open()
    const remote = askRemotely(h.sdk, params, open)
    // Long enough for the availability probe to time out and settle the ask.
    await Bun.sleep(20)

    expect(h.peer.requests).toHaveLength(0)
    expect(open.settled).toBeUndefined()

    remote.close()
    expect(h.peer.closed).toHaveLength(0)
  })

  test("the terminal answer is the only one, and it reports itself as the window", () => {
    const h = harness({ withExtension: false })
    const open = h.open()
    askRemotely(h.sdk, params, open)

    expect(open.settle(goodAnswer, "local")).toBe(true)
    expect(open.source).toBe("local")
  })
})
