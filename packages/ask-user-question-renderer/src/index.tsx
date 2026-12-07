import {
  QUESTIONNAIRE_KIND,
  QUESTIONNAIRE_VERSION,
  answerSchema,
  questionnairePayloadSchema,
  type QuestionnaireQuestion,
} from "@piswitch/ask-user-question/answer"
import type { InteractionRenderer, InteractionRendererProps } from "@piswitch/web/interactions"
import { type KeyboardEvent, useRef, useState } from "react"
import {
  type QuestionDraft,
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
} from "./form.ts"

/**
 * The questionnaire card: the terminal dialog's counterpart in the web client.
 *
 * One tab per question, a review step after them, single-select and multi-select
 * choices with the free-text row every question carries, the checked option's
 * preview beside them, per-question notes and a whole-form note. What the card
 * submits is built by `form.ts` and resolved with the plugin's own gate, so an
 * answer means the same thing whichever window produced it. The plugin still
 * decides: a refusal comes back as `rejection` and the card stays open, holding
 * everything the person typed, with the plugin's reason beside it.
 *
 * The payload shape is the plugin's (`@piswitch/ask-user-question/answer`) and so
 * is the answer shape, so this card cannot drift from the gate that decides it.
 */

/** Everything a panel needs to draw and move one form; the card owns the state. */
interface PanelProps {
  questions: QuestionnaireQuestion[]
  form: QuestionnaireForm
  idPrefix: string
  waiting: boolean
  onChange(next: QuestionnaireForm): void
  onCancel(): void
}

export interface QuestionPanelProps extends PanelProps {
  questionIndex: number
}

export interface ReviewPanelProps extends PanelProps {
  onSubmit(): void
}

/** Cancel on every tab, as Esc is, and the one Submit at the end of the review step. */
function PanelActions({
  waiting,
  onCancel,
  submit,
}: {
  waiting: boolean
  onCancel(): void
  /** The review step's one Submit; a question tab has no submit of its own. */
  submit?: { label: string; onClick(): void }
}) {
  return (
    <div className="interaction-actions">
      <button type="button" className="btn interaction-cancel" disabled={waiting} onClick={onCancel}>
        Cancel
      </button>
      {submit ? (
        <button type="button" className="btn interaction-submit" disabled={waiting} onClick={submit.onClick}>
          {waiting ? "Waiting for the plugin…" : submit.label}
        </button>
      ) : null}
    </div>
  )
}

/**
 * One question: its choices as radios or checkboxes, the free-text row, its note
 * and — beside the choices, whole, when the plugin sent one — the preview of the
 * option currently checked.
 */
export function QuestionPanel({
  questions,
  form,
  questionIndex,
  idPrefix,
  waiting,
  onChange,
  onCancel,
}: QuestionPanelProps) {
  const question = questions[questionIndex]
  if (!question) return null
  const draft: QuestionDraft = draftAt(form, questionIndex)
  const multiSelect = question.multiSelect === true
  const previewIndex = previewIndexOf(draft)
  const previewOption = question.options[previewIndex]
  const hasPreview = question.options.some((option) => option.preview !== undefined)
  const textId = `${idPrefix}-text-${questionIndex}`
  const noteId = `${idPrefix}-note-${questionIndex}`

  return (
    <section
      className="questionnaire-panel"
      role="tabpanel"
      id={`${idPrefix}-panel-${questionIndex}`}
      aria-labelledby={`${idPrefix}-tab-${questionIndex}`}
    >
      <div className={`questionnaire-body${hasPreview ? " questionnaire-body-preview" : ""}`}>
        <div className="questionnaire-choices">
          <ul
            className="questionnaire-options"
            role={multiSelect ? "group" : "radiogroup"}
            aria-label={question.question}
          >
            {question.options.map((option, optionIndex) => (
              <li key={option.label} className="questionnaire-option">
                <label>
                  <input
                    type={multiSelect ? "checkbox" : "radio"}
                    name={`${idPrefix}-choice-${questionIndex}`}
                    checked={draft.optionIndexes.includes(optionIndex)}
                    disabled={waiting}
                    onChange={() =>
                      onChange(
                        multiSelect
                          ? toggleOption(form, questionIndex, optionIndex)
                          : pickOption(form, questionIndex, optionIndex),
                      )
                    }
                  />
                  <span className="questionnaire-label">{option.label}</span>
                  <span className="questionnaire-description">{option.description}</span>
                </label>
              </li>
            ))}
          </ul>

          <label className="interaction-label" htmlFor={textId}>
            Or answer in your own words
          </label>
          <textarea
            id={textId}
            className="interaction-text"
            rows={2}
            value={draft.text}
            disabled={waiting}
            onChange={(event) => onChange(setAnswerText(form, questions, questionIndex, event.target.value))}
          />

          <label className="interaction-label" htmlFor={noteId}>
            Note for this question
          </label>
          <textarea
            id={noteId}
            className="interaction-text"
            rows={2}
            value={draft.note}
            disabled={waiting}
            placeholder="The plugin records this with your answer"
            onChange={(event) => onChange(setNote(form, questionIndex, event.target.value))}
          />
        </div>

        {hasPreview ? (
          <aside className="questionnaire-preview-pane" aria-label="Preview">
            <p className="interaction-kind">{previewOption?.label ?? question.header}</p>
            {previewOption?.preview ? (
              <pre className="questionnaire-preview">{previewOption.preview}</pre>
            ) : (
              <p className="interaction-note">No preview available</p>
            )}
          </aside>
        ) : null}
      </div>

      <PanelActions waiting={waiting} onCancel={onCancel} />
    </section>
  )
}

/**
 * The review step: what the plugin would record for each question, the whole-form
 * note, and — while anything is still blank — the questions to go back to. Every
 * row is a way back to its tab.
 */
export function ReviewPanel({ questions, form, idPrefix, waiting, onChange, onCancel, onSubmit }: ReviewPanelProps) {
  const rows = reviewRows(questions, form)
  const warning = reviewWarning(rows)
  const noteId = `${idPrefix}-global-note`

  return (
    <section
      className="questionnaire-panel"
      role="tabpanel"
      id={`${idPrefix}-panel-${questions.length}`}
      aria-labelledby={`${idPrefix}-tab-${questions.length}`}
    >
      <ol className="questionnaire-review">
        {rows.map((row) => (
          <li key={row.questionIndex} className="questionnaire-review-row">
            <button
              type="button"
              className="questionnaire-review-header"
              onClick={() => onChange(openTab(form, row.questionIndex, questions.length))}
            >
              {row.header}
            </button>
            <p className="questionnaire-review-answer" data-answered={row.answered}>
              {row.summary}
            </p>
            {row.note.length > 0 ? <p className="questionnaire-review-note">Note: {row.note}</p> : null}
          </li>
        ))}
      </ol>

      <p
        className={warning === undefined ? "interaction-note" : "questionnaire-review-warning"}
        role="status"
      >
        {warning ?? "Ready to submit your answers?"}
      </p>

      <label className="interaction-label" htmlFor={noteId}>
        Note for the whole form
      </label>
      <textarea
        id={noteId}
        className="interaction-text"
        rows={2}
        value={form.globalNote}
        disabled={waiting}
        placeholder="The plugin records this with the questionnaire"
        onChange={(event) => onChange(setGlobalNote(form, event.target.value))}
      />

      <PanelActions waiting={waiting} onCancel={onCancel} submit={{ label: "Submit answers", onClick: onSubmit }} />
    </section>
  )
}

export function QuestionnaireCard({ request, waiting, rejection, submit }: InteractionRendererProps) {
  const questions = readQuestions(request.payload)
  const [form, setForm] = useState<QuestionnaireForm>(() => emptyForm(questions.length))
  const [local, setLocal] = useState<string | undefined>(undefined)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const idPrefix = `questionnaire-${request.interactionId}`

  if (questions.length === 0) {
    return (
      <article className="interaction" data-kind={request.kind} role="dialog" aria-label="A questionnaire this build cannot read">
        <header className="interaction-header">
          <h3 className="interaction-title">A questionnaire this build cannot read</h3>
        </header>
        <p className="interaction-note">
          The plugin sent a questionnaire with no question. Reload the page, and if it persists report the plugin.
        </p>
        <div className="interaction-actions">
          <button type="button" className="btn interaction-cancel" disabled={waiting} onClick={() => submit({ cancel: true })}>
            Cancel
          </button>
        </div>
      </article>
    )
  }

  const questionCount = questions.length
  // The review step's index is one past the last question; a tab left over from a
  // larger questionnaire lands there rather than nowhere.
  const tab = Math.min(form.tab, questionCount)
  const reviewing = tab === questionCount
  const rows = reviewRows(questions, form)
  const question = reviewing ? undefined : questions[tab]
  const title = reviewing ? "Review your answers" : question!.question
  /** The plugin's refusal of this window's last attempt, or this card's own before it sends one. */
  const refusal = rejection ?? (local === undefined ? undefined : { reason: local })

  const moveTab = (next: number) => setForm((current) => openTab(current, next, questionCount))

  const submitForm = () => {
    if (waiting) return
    const built = buildAnswer(questions, form)
    if (!built.ok) {
      setLocal(built.reason)
      return
    }
    setLocal(undefined)
    submit({ answer: built.answer })
  }

  const tabButton = (index: number, label: string, answered?: boolean) => {
    const selected = index === tab
    return (
      <button
        key={index}
        type="button"
        role="tab"
        id={`${idPrefix}-tab-${index}`}
        aria-selected={selected}
        tabIndex={selected ? 0 : -1}
        className="questionnaire-tab"
        data-answered={answered === undefined ? undefined : answered}
        ref={(element) => {
          tabRefs.current[index] = element
        }}
        onClick={() => moveTab(index)}
      >
        <span aria-hidden="true">{answered === undefined ? "✓" : answered ? "■" : "□"}</span> {label}
      </button>
    )
  }

  return (
    <article
      className="interaction questionnaire"
      data-kind={request.kind}
      data-version={request.version}
      role="dialog"
      aria-labelledby={`${idPrefix}-title`}
    >
      <header className="interaction-header">
        <div>
          <h3 className="interaction-title" id={`${idPrefix}-title`}>
            {title}
          </h3>
          {question ? <p className="interaction-kind">{question.header}</p> : null}
        </div>
      </header>

      <div
        className="questionnaire-tabs"
        role="tablist"
        aria-label="Questions"
        onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
          const next = tabForKey(tab, event.key, questionCount)
          if (next === undefined) return
          event.preventDefault()
          moveTab(next)
          tabRefs.current[next]?.focus()
        }}
      >
        {questions.map((item, index) => tabButton(index, rows[index]?.header ?? item.header, rows[index]?.answered))}
        {tabButton(questionCount, "Review")}
      </div>

      {refusal ? (
        <p className="interaction-rejection" role="alert">
          {rejection?.code ? <code>{rejection.code}</code> : null} {refusal.reason}
        </p>
      ) : null}

      {reviewing ? (
        <ReviewPanel
          questions={questions}
          form={form}
          idPrefix={idPrefix}
          waiting={waiting}
          onChange={setForm}
          onCancel={() => submit({ cancel: true })}
          onSubmit={submitForm}
        />
      ) : (
        <QuestionPanel
          questions={questions}
          form={form}
          questionIndex={tab}
          idPrefix={idPrefix}
          waiting={waiting}
          onChange={setForm}
          onCancel={() => submit({ cancel: true })}
        />
      )}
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

export { readQuestions }
