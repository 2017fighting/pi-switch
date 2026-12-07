import {
  QUESTIONNAIRE_KIND,
  QUESTIONNAIRE_VERSION,
  type QuestionnaireQuestion,
} from "@piswitch/ask-user-question/answer"
import type { InteractionRequestRecord } from "@piswitch/protocol"

/**
 * The questions the card tests draw: one single-select with a preview, one
 * multi-select whose first option carries a very long snippet, and one with no
 * previews at all — between them every shape the ticket names.
 */
export const LONG_PREVIEW = `${"┌".repeat(1)}${"abcdefghij".repeat(40)}`

export const colourQuestion: QuestionnaireQuestion = {
  question: "Which colour?",
  header: "Colour",
  multiSelect: false,
  options: [
    { label: "Red", description: "warm" },
    { label: "Blue", description: "cool", preview: "```\n#0000ff\n```" },
  ],
}

export const featureQuestion: QuestionnaireQuestion = {
  question: "Which features do you want?",
  header: "Features",
  multiSelect: true,
  options: [
    { label: "Syntax highlight", description: "colours in the editor", preview: LONG_PREVIEW },
    { label: "Autocomplete", description: "suggests as you type" },
    { label: "Search", description: "find in files" },
  ],
}

export const releaseQuestion: QuestionnaireQuestion = {
  question: "Which release?",
  header: "Release",
  multiSelect: false,
  options: [
    { label: "Patch", description: "bug fixes only" },
    { label: "Minor", description: "new features" },
  ],
}

export const questions: QuestionnaireQuestion[] = [colourQuestion, featureQuestion, releaseQuestion]

export const request: InteractionRequestRecord = {
  interactionId: "interaction-1",
  kind: QUESTIONNAIRE_KIND,
  version: QUESTIONNAIRE_VERSION,
  payload: { questions },
}
