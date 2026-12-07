import {
  QUESTIONNAIRE_KIND,
  QUESTIONNAIRE_VERSION,
  answerSchema,
  questionnairePayloadSchema,
  readAnswer,
  type QuestionnaireQuestion,
} from "@piswitch/ask-user-question/answer"
import type { InteractionRenderer, InteractionRendererProps } from "@piswitch/web/interactions"
import { useState } from "react"

/**
 * The minimum viable questionnaire card for ticket #22: one question, its options
 * as a single-select, a free-text answer, submit and cancel.
 *
 * Full parity with the terminal dialog — tabs, multi-select, previews, notes and
 * the review step — is #23, deliberately not built here. What this card does own
 * is the contract: the payload shape it reads is the plugin's own
 * (`@piswitch/ask-user-question/answer`), and every answer it submits is checked
 * with that package's resolver before it leaves the browser, so a card cannot
 * send the plugin an answer its gate will refuse for a reason it could have
 * named itself.
 */
function QuestionnaireCard({ request, waiting, rejection, submit }: InteractionRendererProps) {
  const questions = readQuestions(request.payload)
  const question = questions[0]
  const [picked, setPicked] = useState<number | undefined>(undefined)
  const [text, setText] = useState("")

  if (!question) {
    return (
      <article className="interaction" data-kind={request.kind}>
        <header className="interaction-header">
          <h3 className="interaction-title">A questionnaire this build cannot read</h3>
        </header>
        <p className="interaction-note">
          The plugin sent a questionnaire with no question. Reload the page, and if it persists report the plugin.
        </p>
        <div className="interaction-actions">
          <button type="button" className="btn interaction-cancel" onClick={() => submit({ cancel: true })}>
            Cancel
          </button>
        </div>
      </article>
    )
  }

  /** The answer this card would send, resolved with the plugin's own gate. */
  const draft = (): { ok: true; answer: unknown } | { ok: false; reason: string } => {
    const trimmed = text.trim()
    const entry =
      trimmed.length > 0
        ? { questionIndex: 0, text: trimmed }
        : picked === undefined
          ? undefined
          : { questionIndex: 0, optionIndexes: [picked] }
    if (!entry) return { ok: false, reason: "Pick an option or type an answer." }

    const answer = { answers: [entry] }
    const outcome = readAnswer(questions, answer)
    return outcome.ok ? { ok: true, answer } : { ok: false, reason: outcome.reason }
  }

  const [local, setLocal] = useState<string | undefined>(undefined)
  const ready = picked !== undefined || text.trim().length > 0
  const blocked = waiting || !ready

  return (
    <article className="interaction questionnaire" data-kind={request.kind} data-version={request.version}>
      <header className="interaction-header">
        <div>
          <h3 className="interaction-title">{question.question}</h3>
          <p className="interaction-kind">{question.header}</p>
        </div>
      </header>

      <ul className="questionnaire-options" role="radiogroup" aria-label={question.question}>
        {question.options.map((option, index) => (
          <li key={option.label} className="questionnaire-option">
            <label>
              <input
                type="radio"
                name={`questionnaire-${request.interactionId}`}
                checked={picked === index}
                disabled={waiting}
                onChange={() => {
                  setPicked(index)
                  setLocal(undefined)
                }}
              />
              <span className="questionnaire-label">{option.label}</span>
              <span className="questionnaire-description">{option.description}</span>
            </label>
          </li>
        ))}
      </ul>

      {rejection || local ? (
        <p className="interaction-rejection" role="alert">
          {rejection?.code ? <code>{rejection.code}</code> : null} {rejection?.reason ?? local}
        </p>
      ) : null}

      <form
        className="interaction-answer"
        onSubmit={(event) => {
          event.preventDefault()
          if (waiting) return
          const outcome = draft()
          if (!outcome.ok) {
            setLocal(outcome.reason)
            return
          }
          setLocal(undefined)
          submit({ answer: outcome.answer })
        }}
      >
        <label className="interaction-label" htmlFor={`questionnaire-text-${request.interactionId}`}>
          Or answer in your own words
        </label>
        <textarea
          id={`questionnaire-text-${request.interactionId}`}
          className="interaction-text"
          rows={2}
          value={text}
          disabled={waiting}
          onChange={(event) => {
            setText(event.target.value)
            setLocal(undefined)
          }}
        />
        <div className="interaction-actions">
          <button
            type="button"
            className="btn interaction-cancel"
            disabled={waiting}
            onClick={() => submit({ cancel: true })}
          >
            Cancel
          </button>
          <button type="submit" className="btn interaction-submit" disabled={blocked}>
            {waiting ? "Waiting for the plugin…" : "Submit answer"}
          </button>
        </div>
      </form>
    </article>
  )
}

/** The payload is the plugin's, still untrusted: a shape this build cannot read is no question. */
function readQuestions(payload: unknown): QuestionnaireQuestion[] {
  const record = payload as { questions?: unknown } | null | undefined
  const questions = Array.isArray(record?.questions) ? record.questions : []
  return questions.filter(
    (question): question is QuestionnaireQuestion =>
      typeof question === "object" &&
      question !== null &&
      typeof (question as QuestionnaireQuestion).question === "string" &&
      Array.isArray((question as QuestionnaireQuestion).options),
  )
}

/**
 * The web client's registry entry for this plugin. One `(kind, version)` pair,
 * one card: the payload shape and the answer shape are the plugin package's, so
 * the card cannot drift from the gate that decides its answers.
 */
export const renderer: InteractionRenderer = {
  kind: QUESTIONNAIRE_KIND,
  version: QUESTIONNAIRE_VERSION,
  schema: questionnairePayloadSchema,
  answerSchema,
  Component: QuestionnaireCard,
}

export { QuestionnaireCard, readQuestions }
