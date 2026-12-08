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

function PanelActions({
  waiting,
  onCancel,
  submit,
}: {
  waiting: boolean
  onCancel(): void
  submit?: { label: string; onClick(): void }
}) {
  return (
    <div className="ic-foot">
      <span className="muted" style={{ fontSize: "0.72rem" }}>
        First answer wins — terminal dialog closes automatically
      </span>
      <div className="composer-btns">
        <button type="button" className="btn interaction-cancel" disabled={waiting} onClick={onCancel}>
          Cancel
        </button>
        {submit ? (
          <button type="button" className="btn primary interaction-submit" disabled={waiting} onClick={submit.onClick}>
            {waiting ? "Waiting for the plugin…" : submit.label}
          </button>
        ) : null}
      </div>
    </div>
  )
}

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

  const optionsList = (
    <ul
      className="ic-options"
      role={multiSelect ? "group" : "radiogroup"}
      aria-label={question.question}
    >
      {question.options.map((option, optionIndex) => (
        <li key={option.label}>
          <label className="ic-option">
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
            <span className="ic-option-text">
              <strong>{option.label}</strong>
              {option.description ? <span className="ic-option-desc">{option.description}</span> : null}
            </span>
          </label>
        </li>
      ))}
    </ul>
  )

  return (
    <section
      className="questionnaire-panel"
      role="tabpanel"
      id={`${idPrefix}-panel-${questionIndex}`}
      aria-labelledby={`${idPrefix}-tab-${questionIndex}`}
    >
      <div className="ic-body">
        <h3 className="ic-question-title" id={`${idPrefix}-title`}>
          {question.question}
        </h3>

        {hasPreview ? (
          <div className="ic-split">
            {optionsList}
            <aside className="ic-preview-pane" aria-label="Preview">
              <div className="ic-preview-head">
                <span>Preview: {previewOption?.label ?? question.header}</span>
                <span>Option {previewIndex + 1}</span>
              </div>
              <div className="ic-preview-scroll" role="region" aria-label={`Preview of ${previewOption?.label ?? question.header}`} tabIndex={0}>
                {previewOption?.preview ? (
                  <pre className="questionnaire-preview">
                    <code>{previewOption.preview}</code>
                  </pre>
                ) : (
                  <p className="muted" style={{ fontSize: "var(--text-xs)" }}>
                    No preview available
                  </p>
                )}
              </div>
            </aside>
          </div>
        ) : (
          optionsList
        )}

        <div className="ic-freetext">
          <label className="ic-label" htmlFor={textId}>
            Or answer in your own words
          </label>
          <textarea
            id={textId}
            className="ic-textarea"
            rows={2}
            value={draft.text}
            disabled={waiting}
            placeholder="Type a custom answer..."
            onChange={(event) => onChange(setAnswerText(form, questions, questionIndex, event.target.value))}
          />
        </div>

        <div className="ic-freetext">
          <label className="ic-label" htmlFor={noteId}>
            Note for this question
          </label>
          <textarea
            id={noteId}
            className="ic-textarea"
            rows={2}
            value={draft.note}
            disabled={waiting}
            placeholder="The plugin records this with your answer"
            onChange={(event) => onChange(setNote(form, questionIndex, event.target.value))}
          />
        </div>
      </div>

      <PanelActions waiting={waiting} onCancel={onCancel} />
    </section>
  )
}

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
      <div className="ic-body">
        <h3 className="ic-question-title" id={`${idPrefix}-title`}>
          Review your answers
        </h3>

        <ol className="ic-review-list">
          {rows.map((row) => (
            <li key={row.questionIndex} className={`ic-review-row ${row.answered ? "" : "is-missing"}`.trim()}>
              <div style={{ minWidth: 0 }}>
                <button
                  type="button"
                  className="ic-review-header-btn"
                  onClick={() => onChange(openTab(form, row.questionIndex, questions.length))}
                >
                  {row.questionIndex + 1}. {row.header}
                </button>
                <p className="muted" data-answered={row.answered}>
                  {row.summary}
                </p>
                {row.note.length > 0 ? <p className="muted">Note: {row.note}</p> : null}
              </div>
              <span className={`pill ${row.answered ? "live" : "stale"}`}>
                {row.answered ? "Answered" : "Unanswered"}
              </span>
            </li>
          ))}
        </ol>

        <p className={warning === undefined ? "muted" : "ic-review-warning"} role="status" style={{ fontSize: "var(--text-xs)" }}>
          {warning ?? "Ready to submit your answers?"}
        </p>

        <div className="ic-freetext">
          <label className="ic-label" htmlFor={noteId}>
            Note for the whole form
          </label>
          <textarea
            id={noteId}
            className="ic-textarea"
            rows={2}
            value={form.globalNote}
            disabled={waiting}
            placeholder="The plugin records this with the questionnaire"
            onChange={(event) => onChange(setGlobalNote(form, event.target.value))}
          />
        </div>
      </div>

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
        <div className="ic-head">
          <div className="ic-head-left">
            <span className="pill skill">ask-user-question</span>
            <span>Unreadable payload</span>
          </div>
          <span className="muted mono">id: {request.interactionId}</span>
        </div>
        <div className="ic-body">
          <h3 className="ic-question-title">A questionnaire this build cannot read</h3>
          <p className="muted" style={{ fontSize: "var(--text-xs)" }}>
            The plugin sent a questionnaire with no question. Reload the page, and if it persists report the plugin.
          </p>
        </div>
        <div className="ic-foot">
          <span />
          <div className="composer-btns">
            <button type="button" className="btn interaction-cancel" disabled={waiting} onClick={() => submit({ cancel: true })}>
              Cancel
            </button>
          </div>
        </div>
      </article>
    )
  }

  const questionCount = questions.length
  const tab = Math.min(form.tab, questionCount)
  const reviewing = tab === questionCount
  const rows = reviewRows(questions, form)
  const question = reviewing ? undefined : questions[tab]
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
        className="ic-tab"
        data-answered={answered === undefined ? undefined : answered}
        ref={(element) => {
          tabRefs.current[index] = element
        }}
        onClick={() => moveTab(index)}
      >
        {answered === undefined ? (
          <span aria-hidden="true">✓</span>
        ) : (
          <span className={`status-dot ${answered ? "live" : "stale"}`} aria-hidden="true" />
        )}
        <span>{label}</span>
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
      <div className="ic-head">
        <div className="ic-head-left">
          <span className="pill skill">ask-user-question</span>
          <span>{question ? question.header : "Review"}</span>
        </div>
        <span className="muted mono">id: {request.interactionId} · either window</span>
      </div>

      <div
        className="ic-tabs"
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
        {questions.map((item, index) => tabButton(index, `${index + 1}. ${rows[index]?.header ?? item.header}`, rows[index]?.answered))}
        {tabButton(questionCount, "Review")}
      </div>

      {refusal ? (
        <div className="ic-body" style={{ paddingBottom: 0 }}>
          <div className="ic-validation-err" role="alert">
            <span aria-hidden="true">✗</span>
            <span>
              {rejection?.code ? <code>{rejection.code}</code> : null} {refusal.reason}
            </span>
          </div>
        </div>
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

export const renderer: InteractionRenderer = {
  kind: QUESTIONNAIRE_KIND,
  version: QUESTIONNAIRE_VERSION,
  schema: questionnairePayloadSchema,
  answerSchema,
  Component: QuestionnaireCard,
}

export { readQuestions }
