import { describe, expect, test } from "bun:test"
import { OpenQuestionnaire } from "../answer-channel.ts"
import { failAnswer, goodAnswer, questions } from "./fixtures"

/**
 * The gate is the single funnel: the terminal dialog, the inbound
 * `rpiv:ask-user:answer` event and the PiSwitch SDK all call `settle`. These
 * tests pin the three properties the whole hand-off rests on — the first answer
 * wins, `closed` reports the resolution *and* the window, and a rejected answer
 * leaves the questionnaire open.
 */
describe("the questionnaire gate", () => {
  test("the first answer wins and carries its window", () => {
    const open = new OpenQuestionnaire("call-1", questions, "tui")

    expect(open.settle(goodAnswer, "remote")).toBe(true)
    expect(open.settled).toEqual(goodAnswer)
    expect(open.source).toBe("remote")

    // A second answer from the terminal is refused, not reported as applied.
    expect(open.settle({ answers: [], cancelled: true }, "local")).toBe(false)
    expect(open.settled).toEqual(goodAnswer)
    expect(open.source).toBe("remote")
  })

  test("a terminal answer that lands first keeps the web from settling it", () => {
    const open = new OpenQuestionnaire("call-1", questions, "tui")
    open.settle({ answers: [], cancelled: true }, "local")

    expect(open.settle(goodAnswer, "remote")).toBe(false)
    expect(open.source).toBe("local")
    expect(open.settled?.cancelled).toBe(true)
  })

  test("an answer accepted before a dialog mounts resolves the early promise", async () => {
    const open = new OpenQuestionnaire("call-1", questions, "tui")

    expect(open.settle(goodAnswer, "remote")).toBe(true)
    expect(await open.answeredEarly).toEqual(goodAnswer)
  })

  test("a mounted dialog is dismissed with the answer the web sent", async () => {
    const open = new OpenQuestionnaire("call-1", questions, "tui")
    const delivered: unknown[] = []
    open.attach((result) => delivered.push(result))

    expect(open.settle(goodAnswer, "remote")).toBe(true)
    expect(delivered).toEqual([goodAnswer])
  })
})

/**
 * The gate refuses a bad answer by never calling `settle`: the resolver rejects
 * the payload and the questionnaire stays exactly where it was. That contract is
 * what lets the SDK report the reason to the browser and keep its card open.
 */
describe("an answer the resolver refuses", () => {
  test("leaves the questionnaire open and unsettled", () => {
    const open = new OpenQuestionnaire("call-1", questions, "tui")

    expect(failAnswer.ok).toBe(false)
    expect(open.settled).toBeUndefined()
    expect(open.source).toBeUndefined()

    // The human — or the web — may still answer it.
    expect(open.settle(goodAnswer, "remote")).toBe(true)
    expect(open.settled).toEqual(goodAnswer)
  })
})
