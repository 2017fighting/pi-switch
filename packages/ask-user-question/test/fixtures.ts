import { readAnswer } from "../answer.ts"
import type { QuestionData, QuestionnaireResult } from "../tool/types.ts"

export const questions: QuestionData[] = [
  {
    question: "Which colour?",
    header: "Colour",
    multiSelect: false,
    options: [
      { label: "Red", description: "warm" },
      { label: "Blue", description: "cool", preview: "```\n#0000ff\n```" },
    ],
  },
]

/** What the web sends when the human picks the second option and attaches a note. */
export const answerPayload = { answers: [{ questionIndex: 0, optionIndexes: [1], notes: "match the logo" }] }

export const goodAnswer: QuestionnaireResult = {
  answers: [
    {
      questionIndex: 0,
      question: "Which colour?",
      kind: "option",
      answer: "Blue",
      preview: "```\n#0000ff\n```",
      notes: "match the logo",
    },
  ],
  cancelled: false,
}

/** The same payload resolved through the shared resolver: the gate's own reading. */
export const resolved = readAnswer(questions, answerPayload)

export const failAnswer = readAnswer(questions, { answers: [{ questionIndex: 0, optionIndexes: [7] }] })
