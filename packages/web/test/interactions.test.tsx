import { describe, expect, test } from "bun:test"
import type { InteractionRequestRecord } from "@piswitch/protocol"
import { renderToStaticMarkup } from "react-dom/server"
import "../src/renderers"
import { GenericInteractionCard, InteractionCards } from "../src/InteractionCard"
import {
  applyClosed,
  applyPending,
  applyPendingSet,
  applyRelayError,
  applyRequest,
  applyResult,
  emptyInteractions,
  markAttempt,
  interactionRenderers,
  rendererFor,
  type InteractionCardState,
  type InteractionRenderer,
} from "../src/interactions"

/** A question from a plugin with no renderer of its own: the generic card's case. */
const deployQuestion: InteractionRequestRecord = {
  interactionId: "interaction-1",
  kind: "another-plugin:survey",
  version: 1,
  payload: { questions: [{ id: "colour", prompt: "Which colour?" }] },
}

const secondQuestion: InteractionRequestRecord = {
  interactionId: "interaction-2",
  kind: "my-plugin:confirm",
  version: 2,
  payload: { message: "Deploy to production?" },
}

function oneCard(): InteractionCardState[] {
  return applyRequest(emptyInteractions, deployQuestion)
}

describe("the interaction reducer", () => {
  test("a request opens a card and a duplicate open id changes nothing", () => {
    const opened = oneCard()
    expect(opened).toHaveLength(1)
    expect(opened[0]!.request).toEqual(deployQuestion)

    const replayed = applyRequest(opened, { ...deployQuestion, payload: { replaced: true } })
    expect(replayed).toBe(opened)
    expect(replayed[0]!.request.payload).toEqual(deployQuestion.payload)
  })

  test("the listPending replay adds the questions asked before this window connected, first request wins", () => {
    const opened = applyRequest(emptyInteractions, deployQuestion)
    const replayed = applyPending(opened, [deployQuestion, secondQuestion])

    expect(replayed.map((card) => card.request.interactionId)).toEqual(["interaction-1", "interaction-2"])
    expect(replayed[0]!.request.payload).toEqual(deployQuestion.payload)
  })

  test("the corrected set after a reattach adds what was asked while disconnected", () => {
    const corrected = applyPendingSet(oneCard(), [deployQuestion, secondQuestion])

    expect(corrected.map((card) => card.request.interactionId)).toEqual(["interaction-1", "interaction-2"])
  })

  test("the corrected set drops a question answered elsewhere during the gap", () => {
    const both = applyPending(oneCard(), [deployQuestion, secondQuestion])
    const corrected = applyPendingSet(both, [secondQuestion])

    expect(corrected.map((card) => card.request.interactionId)).toEqual(["interaction-2"])
    expect(applyPendingSet(both, [])).toEqual([])
  })

  test("a card that stays open keeps its attempt and its rejection across the correction", () => {
    const rejected = applyResult(markAttempt(oneCard(), "interaction-1", "attempt-1"), {
      interactionId: "interaction-1",
      requestId: "attempt-1",
      ok: false,
      reason: "say more",
    })
    const corrected = applyPendingSet(rejected, [deployQuestion])

    expect(corrected[0]!.rejection).toEqual({ reason: "say more" })
  })

  test("an identical set is the same state, so nothing repaints", () => {
    const state = oneCard()
    expect(applyPendingSet(state, [deployQuestion])).toBe(state)
    expect(applyPendingSet(emptyInteractions, [])).toBe(emptyInteractions)
  })

  test("this window's first attempt wins: a second submit while it waits is ignored", () => {
    const waiting = markAttempt(oneCard(), "interaction-1", "attempt-1")
    expect(waiting[0]!.attempt).toEqual({ requestId: "attempt-1" })

    const secondSubmit = markAttempt(waiting, "interaction-1", "attempt-2")
    expect(secondSubmit).toBe(waiting)
  })

  test("a rejection keeps the card open with the plugin's reason and lets the human try again", () => {
    const waiting = markAttempt(oneCard(), "interaction-1", "attempt-1")
    const rejected = applyResult(waiting, {
      interactionId: "interaction-1",
      requestId: "attempt-1",
      ok: false,
      code: "invalid_answer",
      reason: "Pick one of the offered colours.",
    })

    expect(rejected).toHaveLength(1)
    expect(rejected[0]!.attempt).toBeUndefined()
    expect(rejected[0]!.rejection).toEqual({
      code: "invalid_answer",
      reason: "Pick one of the offered colours.",
    })

    const retried = markAttempt(rejected, "interaction-1", "attempt-3")
    expect(retried[0]!.attempt).toEqual({ requestId: "attempt-3" })
  })

  test("an acceptance does not close the card: only the plugin's closed does", () => {
    const waiting = markAttempt(oneCard(), "interaction-1", "attempt-1")
    const accepted = applyResult(waiting, { interactionId: "interaction-1", requestId: "attempt-1", ok: true })

    expect(accepted).toHaveLength(1)
    expect(accepted[0]!.accepted).toBe(true)
    expect(accepted[0]!.attempt).toBeUndefined()

    const closed = applyClosed(accepted, { interactionId: "interaction-1", resolution: "answered", source: "remote" })
    expect(closed).toEqual([])
  })

  test("a verdict for another window's attempt is not this card's rejection", () => {
    const waiting = markAttempt(oneCard(), "interaction-1", "attempt-1")
    const untouched = applyResult(waiting, {
      interactionId: "interaction-1",
      requestId: "someone-else",
      ok: false,
      reason: "not yours",
    })

    expect(untouched).toBe(waiting)
    expect(untouched[0]!.attempt).toEqual({ requestId: "attempt-1" })
  })

  test("the first verdict on an attempt wins: a late duplicate changes nothing", () => {
    const waiting = markAttempt(oneCard(), "interaction-1", "attempt-1")
    const rejected = applyResult(waiting, {
      interactionId: "interaction-1",
      requestId: "attempt-1",
      ok: false,
      reason: "no",
    })

    expect(
      applyResult(rejected, { interactionId: "interaction-1", requestId: "attempt-1", ok: true }),
    ).toBe(rejected)
  })

  test("a close is idempotent and ignores an id that is not open", () => {
    const opened = oneCard()
    const closed = applyClosed(opened, { interactionId: "interaction-1", resolution: "canceled" })
    expect(closed).toEqual([])

    expect(applyClosed(closed, { interactionId: "interaction-1", resolution: "canceled" })).toBe(closed)
    expect(applyClosed(opened, { interactionId: "never-opened", resolution: "answered" })).toBe(opened)
  })

  test("a relayed answer the server cannot deliver fails this window's attempt inline", () => {
    const waiting = markAttempt(oneCard(), "interaction-1", "attempt-1")
    const failed = applyRelayError(waiting, "attempt-1", "instance_not_found")

    expect(failed[0]!.attempt).toBeUndefined()
    expect(failed[0]!.rejection?.code).toBe("instance_not_found")
    expect(failed[0]!.rejection?.reason).toContain("no longer connected")
  })
})

describe("the renderer registry", () => {
  const renderer: InteractionRenderer = {
    kind: "@piswitch/ask-user-question:questionnaire",
    version: 1,
    Component: () => null,
  }

  test("a renderer is matched on the exact kind and version pair", () => {
    expect(rendererFor(renderer.kind, 1, [renderer])).toBe(renderer)
    expect(rendererFor(renderer.kind, 2, [renderer])).toBeUndefined()
    expect(rendererFor("another:question", 1, [renderer])).toBeUndefined()
  })

  test("the app's registry is filled by renderers.ts, and every other question falls back", () => {
    expect(interactionRenderers.length).toBeGreaterThan(0)
    expect(rendererFor(deployQuestion.kind, deployQuestion.version)).toBeUndefined()
  })
})

describe("the generic fail-closed card", () => {
  const noop = () => {}

  test("it shows the raw payload and offers a free-text answer and a cancel", () => {
    const html = renderToStaticMarkup(
      <GenericInteractionCard request={deployQuestion} waiting={false} submit={noop} />,
    )

    expect(html).toContain("A plugin is asking")
    expect(html).toContain(deployQuestion.kind)
    expect(html).toContain("version 1")
    expect(html).toContain("Which colour?")
    expect(html).toContain("Your answer")
    expect(html).toContain("Submit answer")
    expect(html).toContain("Cancel")
  })

  test("a rejection is shown inline while the card stays open", () => {
    const html = renderToStaticMarkup(
      <GenericInteractionCard
        request={deployQuestion}
        waiting={false}
        rejection={{ code: "invalid_answer", reason: "Pick one of the offered colours." }}
        submit={noop}
      />,
    )

    expect(html).toContain("invalid_answer")
    expect(html).toContain("Pick one of the offered colours.")
    expect(html).toContain("Submit answer")
  })

  test("while the plugin decides, the card cannot submit again", () => {
    const html = renderToStaticMarkup(
      <GenericInteractionCard request={deployQuestion} waiting={true} submit={noop} />,
    )

    expect(html).toContain("Waiting for the plugin")
    expect(html).toContain('disabled=""')
  })

  test("one card per open interaction, and none when nothing is open", () => {
    const card = { request: deployQuestion }
    const html = renderToStaticMarkup(<InteractionCards cards={[card]} onSubmit={noop} />)
    expect(html.match(/class="interaction"/g)?.length).toBe(1)
    expect(html).toContain("Which colour?")

    expect(renderToStaticMarkup(<InteractionCards cards={[]} onSubmit={noop} />)).toBe("")
  })
})
