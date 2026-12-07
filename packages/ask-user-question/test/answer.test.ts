import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import {
  QUESTIONNAIRE_KIND,
  QUESTIONNAIRE_VERSION,
  answerSchema,
  questionnairePayload,
  questionnairePayloadSchema,
  readAnswer,
  resolveExternalAnswer,
} from "../answer.ts"
import { questions } from "./fixtures.ts"

describe("the `./answer` subpath", () => {
  test("it carries the payload and answer schemas a renderer needs", () => {
    expect(QUESTIONNAIRE_KIND).toBe("@piswitch/ask-user-question:questionnaire")
    expect(QUESTIONNAIRE_VERSION).toBe(1)
    expect(questionnairePayloadSchema).toBeDefined()
    expect(answerSchema).toBeDefined()
    expect(typeof resolveExternalAnswer).toBe("function")
  })

  test("it ships the option previews inline, because a renderer has to draw them", () => {
    expect(questionnairePayload({ questions })).toEqual({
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

  test("a renderer's pre-check and the plugin's gate read an answer the same way", () => {
    const answer = { answers: [{ questionIndex: 0, optionIndexes: [1] }] }
    expect(readAnswer(questions, answer)).toEqual(resolveExternalAnswer(questions, answer))
    expect(readAnswer(questions, answer).ok).toBe(true)
    expect(readAnswer(questions, { answers: [{ questionIndex: 0 }] })).toMatchObject({
      ok: false,
      code: "invalid_answer",
    })
    expect(readAnswer(questions, "not an object")).toMatchObject({ ok: false, code: "invalid_payload" })
  })

  test("notes and the global note ride the same answer shape the terminal produces", () => {
    const outcome = readAnswer(questions, {
      answers: [{ questionIndex: 0, optionIndexes: [0], notes: "  as in the logo  " }],
      globalNote: "ship it",
    })
    expect(outcome).toMatchObject({
      ok: true,
      result: {
        answers: [{ questionIndex: 0, kind: "option", answer: "Red", notes: "as in the logo" }],
        globalNote: "ship it",
      },
    })
  })

  /**
   * Browser-safe is a property of the emitted bundle, not of the source: type-only
   * imports are erased by the bundler, and only what survives could reach a
   * renderer. The bundle is built exactly as the web app builds it.
   */
  test("it bundles for the browser with no pi, no TUI and no filesystem in the output", async () => {
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, "..", "answer.ts")],
      target: "browser",
      format: "esm",
    })
    expect(built.success).toBe(true)
    const output = (await built.outputs[0]!.text()).toString()
    for (const forbidden of [
      "@earendil-works/pi-tui",
      "@earendil-works/pi-coding-agent",
      "node:fs",
      "node:os",
      "node:path",
      "node:child_process",
      "QuestionnaireSession",
      "CURSOR_MARKER",
    ]) {
      expect(output).not.toContain(forbidden)
    }
    // The schema and the resolver are what a renderer actually uses, so they are there.
    expect(output).toContain("questionIndex")
    expect(output).toContain("optionIndexes")
  })
})
