import { readAnswer } from "@piswitch/ask-user-question/answer"
import { describe, expect, test } from "bun:test"
import {
  type QuestionnaireForm,
  buildAnswer,
  draftAt,
  emptyForm,
  openTab,
  pickOption,
  previewIndexOf,
  reviewRows,
  reviewWarning,
  setAnswerText,
  setGlobalNote,
  setNote,
  tabForKey,
  toggleOption,
} from "../src/form.ts"
import { questions } from "./fixtures.ts"

/** Colour picked, features checked, release typed into: a form the plugin's gate accepts. */
function answeredForm(): QuestionnaireForm {
  let form = emptyForm(questions.length)
  form = pickOption(form, 0, 1)
  form = toggleOption(form, 1, 0)
  form = setAnswerText(form, questions, 2, "Ship it")
  return form
}

describe("the tabs", () => {
  test("a form opens on the first question with nothing picked, typed or noted", () => {
    const form = emptyForm(questions.length)
    expect(form.tab).toBe(0)
    expect(form.globalNote).toBe("")
    expect(form.drafts).toEqual([
      { optionIndexes: [], text: "", note: "" },
      { optionIndexes: [], text: "", note: "" },
      { optionIndexes: [], text: "", note: "" },
    ])
  })

  test("a form built for another questionnaire still records what is typed", () => {
    const form = pickOption(emptyForm(0), 2, 1)
    expect(draftAt(form, 2)).toEqual({ optionIndexes: [1], text: "", note: "" })
    expect(draftAt(form, 1)).toEqual({ optionIndexes: [], text: "", note: "" })
  })

  test("a tab lands on its question or on the review step, never past it", () => {
    const form = emptyForm(questions.length)
    expect(openTab(form, 2, questions.length).tab).toBe(2)
    expect(openTab(form, questions.length, questions.length).tab).toBe(questions.length)
    expect(openTab(form, 99, questions.length).tab).toBe(questions.length)
    expect(openTab(form, -3, questions.length).tab).toBe(0)
    // Moving where the form already is keeps the same form, so nothing re-renders for it.
    expect(openTab(form, 0, questions.length)).toBe(form)
  })

  test("the arrow, home and end keys walk the tabs and wrap onto the review step", () => {
    expect(tabForKey(0, "ArrowRight", 3)).toBe(1)
    expect(tabForKey(2, "ArrowRight", 3)).toBe(3)
    expect(tabForKey(3, "ArrowRight", 3)).toBe(0)
    expect(tabForKey(0, "ArrowLeft", 3)).toBe(3)
    expect(tabForKey(3, "Home", 3)).toBe(0)
    expect(tabForKey(0, "End", 3)).toBe(3)
    expect(tabForKey(1, "Enter", 3)).toBeUndefined()
  })
})

describe("a single-select question", () => {
  test("picking an option drops what was typed, and typing drops the pick", () => {
    const typed = setAnswerText(emptyForm(questions.length), questions, 0, "teal")
    expect(draftAt(typed, 0)).toEqual({ optionIndexes: [], text: "teal", note: "" })

    const picked = pickOption(typed, 0, 1)
    expect(draftAt(picked, 0)).toEqual({ optionIndexes: [1], text: "", note: "" })

    const retyped = setAnswerText(picked, questions, 0, "teal")
    expect(draftAt(retyped, 0).optionIndexes).toEqual([])
  })

  test("it sends its one option, which the plugin's gate reads as that option", () => {
    let form = pickOption(emptyForm(questions.length), 0, 1)
    form = toggleOption(form, 1, 0)
    form = setAnswerText(form, questions, 2, "Ship it")

    const built = buildAnswer(questions, form)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(readAnswer(questions, built.answer)).toMatchObject({
      ok: true,
      result: {
        answers: [
          { questionIndex: 0, kind: "option", answer: "Blue", preview: "```\n#0000ff\n```" },
          { questionIndex: 1, kind: "multi", answer: null, selected: ["Syntax highlight"] },
          { questionIndex: 2, kind: "custom", answer: "Ship it" },
        ],
      },
    })
  })
})

describe("a multi-select question", () => {
  test("each press checks or unchecks one option, in authored order", () => {
    let form = toggleOption(emptyForm(questions.length), 1, 2)
    form = toggleOption(form, 1, 0)
    expect(draftAt(form, 1).optionIndexes).toEqual([0, 2])
    form = toggleOption(form, 1, 2)
    expect(draftAt(form, 1).optionIndexes).toEqual([0])
  })

  test("checked options and typed text travel together", () => {
    let form = answeredForm()
    form = setAnswerText(form, questions, 1, "  dark mode  ")
    // The text does not drop the checks a multi-select question already has.
    expect(draftAt(form, 1).optionIndexes).toEqual([0])

    const built = buildAnswer(questions, form)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(readAnswer(questions, built.answer)).toMatchObject({
      result: {
        answers: [
          { questionIndex: 0, kind: "option", answer: "Blue" },
          { questionIndex: 1, kind: "multi", selected: ["Syntax highlight"], answer: "dark mode" },
          { questionIndex: 2, kind: "custom", answer: "Ship it" },
        ],
      },
    })
  })

  test("typed text alone answers it", () => {
    let form = answeredForm()
    form = toggleOption(form, 1, 0)
    form = setAnswerText(form, questions, 1, "dark mode")

    const built = buildAnswer(questions, form)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(readAnswer(questions, built.answer)).toMatchObject({
      result: { answers: [{}, { questionIndex: 1, kind: "multi", selected: [], answer: "dark mode" }, {}] },
    })
  })
})

describe("the notes", () => {
  test("a question's note travels on its answer, trimmed", () => {
    let form = answeredForm()
    form = setNote(form, 0, "  prefers blue ink  ")

    const built = buildAnswer(questions, form)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.answer.answers?.[0]).toEqual({ questionIndex: 0, optionIndexes: [1], notes: "prefers blue ink" })
    const outcome = readAnswer(questions, built.answer)
    expect(outcome.ok && outcome.result.answers[0]?.notes).toBe("prefers blue ink")
  })

  test("a blank note is not sent at all", () => {
    const form = setNote(answeredForm(), 0, "   ")

    const built = buildAnswer(questions, form)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.answer.answers?.[0]).not.toHaveProperty("notes")
  })

  test("the whole-form note reaches the plugin as globalNote, trimmed", () => {
    const built = buildAnswer(questions, setGlobalNote(answeredForm(), "  please keep it small  "))
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.answer.globalNote).toBe("please keep it small")
    expect(readAnswer(questions, built.answer)).toMatchObject({ result: { globalNote: "please keep it small" } })
  })

  test("a blank whole-form note is left out, so a note-free answer stays note-free", () => {
    const built = buildAnswer(questions, setGlobalNote(answeredForm(), "  "))
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.answer).not.toHaveProperty("globalNote")
  })
})

describe("the review step", () => {
  test("it names the questions still blank, in the terminal's words", () => {
    const form = pickOption(emptyForm(questions.length), 0, 1)
    expect(reviewWarning(reviewRows(questions, form))).toBe(
      "⚠ Answer remaining questions before submitting: Features, Release",
    )
  })

  test("it has nothing to warn about once every question is answered", () => {
    const rows = reviewRows(questions, answeredForm())
    expect(rows.map((row) => row.answered)).toEqual([true, true, true])
    expect(reviewWarning(rows)).toBeUndefined()
  })

  test("each row shows the answer the plugin would record", () => {
    let form = answeredForm()
    form = setAnswerText(form, questions, 1, "dark mode")
    form = setNote(form, 2, "no rush")

    const rows = reviewRows(questions, form)
    expect(rows[0]).toMatchObject({ questionIndex: 0, header: "Colour", answered: true, summary: "Blue" })
    expect(rows[1]).toMatchObject({ answered: true, summary: 'Syntax highlight, "dark mode"' })
    expect(rows[2]).toMatchObject({ answered: true, summary: '"Ship it"', note: "no rush" })
  })

  test("an unanswered row says so, and keeps the note its human wrote", () => {
    const form = setNote(emptyForm(questions.length), 1, "still thinking")
    const rows = reviewRows(questions, form)
    expect(rows[1]).toMatchObject({ answered: false, summary: "not answered", note: "still thinking" })
  })

  test("the preview beside the choices follows the checked option", () => {
    const form = emptyForm(questions.length)
    expect(previewIndexOf(draftAt(form, 0))).toBe(0)
    expect(previewIndexOf(draftAt(pickOption(form, 0, 1), 0))).toBe(1)
  })
})

describe("submitting", () => {
  test("an incomplete form is refused here, naming what is blank, and builds no answer", () => {
    const built = buildAnswer(questions, pickOption(emptyForm(questions.length), 0, 1))
    expect(built).toEqual({
      ok: false,
      reason: "⚠ Answer remaining questions before submitting: Features, Release",
      unanswered: [1, 2],
    })
  })

  test("a refused submit changes nothing a person typed", () => {
    const form = setAnswerText(emptyForm(questions.length), questions, 0, "teal")
    const before = structuredClone(form)
    buildAnswer(questions, form)
    expect(form).toEqual(before)
  })

  test("an answer the plugin's gate would refuse is refused here, with the gate's reason", () => {
    let form = pickOption(emptyForm(questions.length), 0, 7)
    form = pickOption(form, 1, 0)
    form = setAnswerText(form, questions, 2, "Ship it")

    const built = buildAnswer(questions, form)
    expect(built).toMatchObject({ ok: false, unanswered: [] })
    if (built.ok) return
    expect(built.reason).toContain("out of range")
  })

  test("a complete form is the answer the gate accepts", () => {
    const built = buildAnswer(questions, answeredForm())
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(readAnswer(questions, built.answer)).toMatchObject({ ok: true, result: { cancelled: false } })
  })
})
