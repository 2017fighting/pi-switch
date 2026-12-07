import type { InteractionRequestRecord } from "@piswitch/protocol"
import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import {
  type QuestionnaireForm,
  emptyForm,
  pickOption,
  setAnswerText,
  setGlobalNote,
  setNote,
  toggleOption,
} from "../src/form.ts"
import { QuestionPanel, QuestionnaireCard, ReviewPanel, readQuestions, renderer } from "../src/index.tsx"
import { LONG_PREVIEW, questions, request } from "./fixtures.ts"

const noop = () => {}

/** Every question answered: colour picked, features checked and typed into, release typed into. */
function answeredForm(): QuestionnaireForm {
  let form = emptyForm(questions.length)
  form = pickOption(form, 0, 1)
  form = toggleOption(form, 1, 0)
  form = setAnswerText(form, questions, 1, "dark mode")
  form = setAnswerText(form, questions, 2, "Ship it")
  return form
}

function render(overrides: Partial<Parameters<typeof QuestionnaireCard>[0]> = {}): string {
  return renderToStaticMarkup(<QuestionnaireCard request={request} waiting={false} submit={noop} {...overrides} />)
}

function renderQuestion(
  questionIndex: number,
  form: QuestionnaireForm = emptyForm(questions.length),
  overrides: Partial<Parameters<typeof QuestionPanel>[0]> = {},
): string {
  return renderToStaticMarkup(
    <QuestionPanel
      questions={questions}
      form={form}
      questionIndex={questionIndex}
      idPrefix="test"
      waiting={false}
      onChange={noop}
      {...overrides}
    />,
  )
}

function renderReview(
  form: QuestionnaireForm = emptyForm(questions.length),
  overrides: Partial<Parameters<typeof ReviewPanel>[0]> = {},
): string {
  return renderToStaticMarkup(
    <ReviewPanel
      questions={questions}
      form={form}
      idPrefix="test"
      waiting={false}
      onChange={noop}
      onSubmit={noop}
      onCancel={noop}
      {...overrides}
    />,
  )
}

describe("the registry entry", () => {
  test("it claims the plugin's exact kind and version, and the payload shape it reads", () => {
    expect(renderer.kind).toBe("@piswitch/ask-user-question:questionnaire")
    expect(renderer.version).toBe(1)
    expect(renderer.schema).toBeDefined()
    expect(renderer.answerSchema).toBeDefined()
    expect(typeof renderer.Component).toBe("function")
  })
})

describe("the questionnaire card", () => {
  test("it is a dialog named by the question on its active tab", () => {
    const html = render()
    expect(html).toContain('role="dialog"')
    expect(html).toContain("Which colour?")
    // The heading is the dialog's accessible name, not just a stray title.
    expect(html).toMatch(/aria-labelledby="[^"]*interaction-1-title"/)
    expect(html).toContain('id="questionnaire-interaction-1-title"')
  })

  test("it draws the first question, its header and every option with its description", () => {
    const html = render()
    expect(html).toContain("Colour")
    expect(html).toContain("Red")
    expect(html).toContain("warm")
    expect(html).toContain("Blue")
    expect(html).toContain("cool")
    expect(html).toContain('type="radio"')
    expect(html).toContain('role="radiogroup"')
  })

  test("every question is a tab, and the review step is the last one", () => {
    const html = render()
    expect(html).toContain('role="tablist"')
    expect(html.match(/role="tab"/g)).toHaveLength(questions.length + 1)
    expect(html).toContain("Colour")
    expect(html).toContain("Features")
    expect(html).toContain("Release")
    expect(html).toContain("Review")
    // Exactly one tab is the selected one; the rest are reachable with the arrow keys.
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(html).toContain('tabindex="-1"')
  })

  test("it offers the free-text row and a note on every question, and a cancel", () => {
    const html = render()
    expect(html).toContain("Or answer in your own words")
    expect(html).toContain("Note for this question")
    expect(html).toContain("Cancel")
  })

  test("the preview beside the choices says so when the option has none", () => {
    // The first option of a question that carries a preview elsewhere.
    const html = render()
    expect(html).toContain("No preview available")
  })

  test("the plugin's rejection is shown inline and the card stays open", () => {
    const html = render({ rejection: { code: "invalid_answer", reason: "Pick one of the offered colours." } })
    expect(html).toContain('role="alert"')
    expect(html).toContain("invalid_answer")
    expect(html).toContain("Pick one of the offered colours.")
    // Nothing is disabled: the human can fix the answer and try again.
    expect(html).not.toContain('disabled=""')
    expect(html).toContain("Which colour?")
  })

  test("while the plugin decides, the card cannot submit twice", () => {
    const html = render({ waiting: true })
    expect(html).toContain('disabled=""')
    expect(renderReview(answeredForm(), { waiting: true })).toContain("Waiting for the plugin")
  })

  test("a payload this build cannot read offers only a cancel, never a dead end", () => {
    const unreadable: InteractionRequestRecord = { ...request, payload: { questions: [] } }
    const html = render({ request: unreadable })
    expect(html).toContain("A questionnaire this build cannot read")
    expect(html).toContain("Cancel")
  })
})

describe("a question's tab", () => {
  test("a multi-select question offers checkboxes instead of radios", () => {
    const html = renderQuestion(1)
    expect(html).toContain('type="checkbox"')
    expect(html).not.toContain('type="radio"')
    expect(html).toContain("Syntax highlight")
    expect(html).toContain("colours in the editor")
  })

  test("a preview is drawn whole beside the choices, however long it is", () => {
    const form = pickOption(emptyForm(questions.length), 1, 0)
    const html = renderQuestion(1, form)
    expect(html).toContain(LONG_PREVIEW)
    expect(html).toMatch(/<pre[^>]*class="[^"]*questionnaire-preview[^"]*"/)
  })

  test("a question with no previews draws no preview pane", () => {
    expect(renderQuestion(2)).not.toContain("questionnaire-preview")
  })

  test("the typed answer and the note are both on the tab, seeded with the draft", () => {
    let form = emptyForm(questions.length)
    form = setAnswerText(form, questions, 0, "teal")
    form = setNote(form, 0, "for the record")
    const html = renderQuestion(0, form)
    expect(html).toContain("teal")
    expect(html).toContain("for the record")
  })
})

describe("the review step", () => {
  test("it names the questions still unanswered, before anything is submitted", () => {
    const html = renderReview()
    expect(html).toContain("Answer remaining questions before submitting:")
    expect(html).toContain("Colour, Features, Release")
    expect(html.match(/not answered/g)).toHaveLength(questions.length)
    expect(html).toContain("Submit answers")
  })

  test("it shows each answer, its note and the whole-form note", () => {
    let form = answeredForm()
    form = setNote(form, 0, "prefers blue ink")
    form = setGlobalNote(form, "keep it small")
    const html = renderReview(form)
    expect(html).toContain("Blue")
    expect(html).toContain("Syntax highlight, &quot;dark mode&quot;")
    expect(html).toContain("prefers blue ink")
    expect(html).toContain("Note for the whole form")
    expect(html).toContain("keep it small")
  })

  test("it is ready to submit once nothing is blank", () => {
    const html = renderReview(answeredForm())
    expect(html).toContain("Ready to submit your answers?")
    expect(html).not.toContain("Answer remaining questions")
  })
})

describe("reading the payload", () => {
  test("a question whose options are not a list reads as no question, not as a crash", () => {
    expect(readQuestions({ questions: [{ question: "Which?", header: "H", options: "nope" }] })).toEqual([])
    expect(readQuestions(undefined)).toEqual([])
    expect(readQuestions({ questions: [{ question: "Which?", header: "H", options: [] }] })).toHaveLength(1)
  })
})
