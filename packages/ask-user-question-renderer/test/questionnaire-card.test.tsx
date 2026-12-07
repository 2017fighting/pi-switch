import { describe, expect, test } from "bun:test"
import { readAnswer } from "@piswitch/ask-user-question/answer"
import type { InteractionRequestRecord } from "@piswitch/protocol"
import { renderToStaticMarkup } from "react-dom/server"
import { QuestionnaireCard, readQuestions, renderer } from "../src/index.tsx"

const request: InteractionRequestRecord = {
  interactionId: "interaction-1",
  kind: "@piswitch/ask-user-question:questionnaire",
  version: 1,
  payload: {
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
  },
}

const noop = () => {}

function render(overrides: Partial<Parameters<typeof QuestionnaireCard>[0]> = {}): string {
  return renderToStaticMarkup(<QuestionnaireCard request={request} waiting={false} submit={noop} {...overrides} />)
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
  test("it draws the question, its header and every option with its description", () => {
    const html = render()
    expect(html).toContain("Which colour?")
    expect(html).toContain("Colour")
    expect(html).toContain("Red")
    expect(html).toContain("warm")
    expect(html).toContain("Blue")
    expect(html).toContain("cool")
    expect(html).toContain('type="radio"')
  })

  test("it offers a free-text answer, a submit and a cancel", () => {
    const html = render()
    expect(html).toContain("Or answer in your own words")
    expect(html).toContain("Submit answer")
    expect(html).toContain("Cancel")
    // Nothing is picked yet, so submitting is not offered as an action that would fail.
    expect(html).toContain("interaction-submit")
    expect(html).toContain('disabled=""')
  })

  test("while the plugin decides, the card cannot submit twice", () => {
    const html = render({ waiting: true })
    expect(html).toContain("Waiting for the plugin")
    expect(html).toContain('disabled=""')
  })

  test("the plugin's rejection is shown inline and the card stays open", () => {
    const html = render({ rejection: { code: "invalid_answer", reason: "Pick one of the offered colours." } })
    expect(html).toContain("invalid_answer")
    expect(html).toContain("Pick one of the offered colours.")
    expect(html).toContain("Submit answer")
  })

  test("a payload this build cannot read offers only a cancel, never a dead end", () => {
    const html = render({ request: { ...request, payload: { questions: [] } } })
    expect(html).toContain("A questionnaire this build cannot read")
    expect(html).toContain("Cancel")
  })

  test("the answers this card builds are the ones the plugin's own gate accepts", () => {
    const questions = [
      {
        question: "Which colour?",
        header: "Colour",
        multiSelect: false,
        options: [
          { label: "Red", description: "warm" },
          { label: "Blue", description: "cool" },
        ],
      },
    ]

    const picked = readAnswer(questions, { answers: [{ questionIndex: 0, optionIndexes: [1] }] })
    expect(picked).toMatchObject({ ok: true, result: { answers: [{ kind: "option", answer: "Blue" }] } })

    const typed = readAnswer(questions, { answers: [{ questionIndex: 0, text: "teal" }] })
    expect(typed).toMatchObject({ ok: true, result: { answers: [{ kind: "custom", answer: "teal" }] } })

    expect(readAnswer(questions, { answers: [{ questionIndex: 0 }] })).toMatchObject({
      ok: false,
      code: "invalid_answer",
    })
  })

  test("a question whose options are not a list reads as no question, not as a crash", () => {
    expect(readQuestions({ questions: [{ question: "Which?", header: "H", options: "nope" }] })).toEqual([])
    expect(readQuestions(undefined)).toEqual([])
    expect(readQuestions({ questions: [{ question: "Which?", header: "H", options: [] }] })).toHaveLength(1)
  })
})
