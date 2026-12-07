import {
  type AnswerEntry,
  type QuestionnaireAnswer,
  type QuestionnaireQuestion,
  readAnswer,
} from "@piswitch/ask-user-question/answer"

/**
 * The card's form state and the handlers that move it, kept pure and away from
 * the markup so each shape the terminal dialog supports — tabs, single-select,
 * multi-select, the free-text row, notes, the review step — is decided in one
 * place and can be tested without a browser.
 *
 * The last word on every answer is still the plugin's: `buildAnswer` resolves
 * what the form holds with `readAnswer`, the same gate that decides it in the
 * terminal, so the card can neither send an answer the gate would refuse nor
 * show a review that disagrees with what the plugin records.
 */

/** One question's draft: the checked options, the typed text and its note. */
export interface QuestionDraft {
  /** Checked options, ascending; a single-select question never holds more than one. */
  optionIndexes: number[]
  text: string
  note: string
}

export interface QuestionnaireForm {
  /** `0..drafts.length-1` names a question tab; `drafts.length` is the review step. */
  tab: number
  drafts: QuestionDraft[]
  /** The whole-form note the plugin receives as `globalNote`. */
  globalNote: string
}

/** One row of the review step: what the plugin would record for a question, or that it is blank. */
export interface ReviewRow {
  questionIndex: number
  /** What the tabs and the warning call the question; `Q<n>` when the plugin sent no header. */
  header: string
  answered: boolean
  /** The plugin's own reading of the draft, or `not answered`. */
  summary: string
  note: string
}

export type BuiltAnswer =
  | { ok: true; answer: QuestionnaireAnswer }
  /** `unanswered` is empty when the plugin's gate refused the answer for another reason. */
  | { ok: false; reason: string; unanswered: number[] }

/** The terminal's `transcript.not_answered`. */
const NOT_ANSWERED = "not answered"
/** The terminal's `(no input)` placeholder, for a multi-select of nothing. */
const NO_INPUT = "(no input)"
/** The terminal's `review.incomplete`, word for word: the same warning, the same names. */
const INCOMPLETE_WARNING = "⚠ Answer remaining questions before submitting:"

const blankDraft = (): QuestionDraft => ({ optionIndexes: [], text: "", note: "" })

/** The draft a question holds, blank when the form was built for a shorter questionnaire. */
export function draftAt(form: QuestionnaireForm, questionIndex: number): QuestionDraft {
  return form.drafts[questionIndex] ?? blankDraft()
}

const headerOf = (question: QuestionnaireQuestion, questionIndex: number): string =>
  question.header.length > 0 ? question.header : `Q${questionIndex + 1}`

function withDraft(form: QuestionnaireForm, questionIndex: number, draft: QuestionDraft): QuestionnaireForm {
  // Grown, never assumed: a card that outlived its request — a reattach can hand it
  // a longer questionnaire — still records what is typed into the new questions.
  const drafts = [...form.drafts]
  while (drafts.length <= questionIndex) drafts.push(blankDraft())
  drafts[questionIndex] = draft
  return { ...form, drafts }
}

/** A form for a questionnaire nobody has touched: the first question, nothing picked, typed or noted. */
export function emptyForm(questionCount: number): QuestionnaireForm {
  return { tab: 0, drafts: Array.from({ length: questionCount }, blankDraft), globalNote: "" }
}

/**
 * Move to a tab. `questionCount` is the review step's index, and anything past it
 * — a tab left over from a larger questionnaire — lands there rather than nowhere.
 */
export function openTab(form: QuestionnaireForm, tab: number, questionCount: number): QuestionnaireForm {
  const clamped = Math.min(Math.max(Math.trunc(tab), 0), questionCount)
  return clamped === form.tab ? form : { ...form, tab: clamped }
}

/**
 * The tab a keyboard press moves to, for a roving tablist of `questionCount`
 * question tabs followed by the review step. `undefined` for keys the tablist
 * does not own, so the press stays with the control that has focus.
 */
export function tabForKey(tab: number, key: string, questionCount: number): number | undefined {
  const count = questionCount + 1
  switch (key) {
    case "ArrowRight":
      return (tab + 1) % count
    case "ArrowLeft":
      return (tab - 1 + count) % count
    case "Home":
      return 0
    case "End":
      return count - 1
    default:
      return undefined
  }
}

/** Single-select: one option at a time, and picking one is the answer instead of the typed text. */
export function pickOption(form: QuestionnaireForm, questionIndex: number, optionIndex: number): QuestionnaireForm {
  return withDraft(form, questionIndex, { ...draftAt(form, questionIndex), optionIndexes: [optionIndex], text: "" })
}

/** Multi-select: each press checks or unchecks one option and leaves the typed text alone. */
export function toggleOption(form: QuestionnaireForm, questionIndex: number, optionIndex: number): QuestionnaireForm {
  const draft = draftAt(form, questionIndex)
  const optionIndexes = draft.optionIndexes.includes(optionIndex)
    ? draft.optionIndexes.filter((index) => index !== optionIndex)
    : [...draft.optionIndexes, optionIndex].sort((left, right) => left - right)
  return withDraft(form, questionIndex, { ...draft, optionIndexes })
}

/**
 * The free-text row, present on every question. On a single-select question
 * typing replaces the picked option, mirroring the terminal's one row pointer;
 * on a multi-select question it travels with the checked options.
 */
export function setAnswerText(
  form: QuestionnaireForm,
  questions: readonly QuestionnaireQuestion[],
  questionIndex: number,
  text: string,
): QuestionnaireForm {
  const draft = draftAt(form, questionIndex)
  const multiSelect = questions[questionIndex]?.multiSelect === true
  return withDraft(form, questionIndex, { ...draft, text, optionIndexes: multiSelect ? draft.optionIndexes : [] })
}

/**
 * The option whose preview is shown beside the choices: the first checked one,
 * else the first option — the web's stand-in for the terminal's focused row.
 */
export function previewIndexOf(draft: QuestionDraft): number {
  return draft.optionIndexes[0] ?? 0
}

export function setNote(form: QuestionnaireForm, questionIndex: number, note: string): QuestionnaireForm {
  return withDraft(form, questionIndex, { ...draftAt(form, questionIndex), note })
}

export function setGlobalNote(form: QuestionnaireForm, note: string): QuestionnaireForm {
  return { ...form, globalNote: note }
}

/**
 * The entry this question would send, or `undefined` while it is unanswered.
 * Single-select sends its one option or its text, never both; multi-select sends
 * whichever of the two it has. Blank text and blank notes are not sent at all.
 */
function answerEntry(
  question: QuestionnaireQuestion,
  questionIndex: number,
  draft: QuestionDraft,
): AnswerEntry | undefined {
  const text = draft.text.trim()
  const note = draft.note.trim()
  const optionIndexes = question.multiSelect === true ? draft.optionIndexes : draft.optionIndexes.slice(0, 1)
  if (optionIndexes.length === 0 && text.length === 0) return undefined
  return {
    questionIndex,
    ...(optionIndexes.length > 0 ? { optionIndexes } : {}),
    ...(text.length > 0 ? { text } : {}),
    ...(note.length > 0 ? { notes: note } : {}),
  }
}

/**
 * The review's one-line reading of one draft: the answer the plugin's gate would
 * record for it, in the terminal transcript's idiom — option labels as written,
 * typed text quoted, `(no input)` for a multi-select of nothing.
 */
function summaryOf(question: QuestionnaireQuestion, questionIndex: number, draft: QuestionDraft): string {
  const entry = answerEntry(question, questionIndex, draft)!
  // One question in, one answer out: the entry is re-indexed for the gate, which
  // reads indexes against the questions it is handed.
  const outcome = readAnswer([question], { answers: [{ ...entry, questionIndex: 0 }] })
  // A well-formed draft always resolves; an option index no option has is the one
  // way it cannot, and then the gate's own words are the honest summary.
  if (!outcome.ok) return outcome.reason
  const answer = outcome.result.answers[0]!
  const picks = answer.kind === "option" ? [answer.answer ?? ""] : (answer.selected ?? [])
  const typed = answer.kind === "multi" || answer.kind === "custom" ? answer.answer : null
  const values = [...picks, ...(typed ? [`"${typed}"`] : [])].filter((value) => value.length > 0)
  return values.length > 0 ? values.join(", ") : NO_INPUT
}

/** One row per question, in tab order: what the review step draws and what the tab marks read. */
export function reviewRows(questions: readonly QuestionnaireQuestion[], form: QuestionnaireForm): ReviewRow[] {
  return questions.map((question, questionIndex) => {
    const draft = draftAt(form, questionIndex)
    const answered = answerEntry(question, questionIndex, draft) !== undefined
    return {
      questionIndex,
      header: headerOf(question, questionIndex),
      answered,
      summary: answered ? summaryOf(question, questionIndex, draft) : NOT_ANSWERED,
      note: draft.note.trim(),
    }
  })
}

/** The review's warning, naming the questions left blank — `undefined` once every one is answered. */
export function reviewWarning(rows: readonly ReviewRow[]): string | undefined {
  const missing = rows.filter((row) => !row.answered).map((row) => row.header)
  return missing.length > 0 ? `${INCOMPLETE_WARNING} ${missing.join(", ")}` : undefined
}

/**
 * The answer this form would submit, resolved with the plugin's own gate. An
 * incomplete form is refused here, naming the questions still blank with the
 * terminal's wording, so an answer that cannot be accepted never leaves the
 * browser; every other refusal is the gate's, reason and all.
 */
export function buildAnswer(questions: readonly QuestionnaireQuestion[], form: QuestionnaireForm): BuiltAnswer {
  const rows = reviewRows(questions, form)
  const warning = reviewWarning(rows)
  if (warning !== undefined) {
    const unanswered = rows.filter((row) => !row.answered).map((row) => row.questionIndex)
    return { ok: false, reason: warning, unanswered }
  }

  // Every row is answered here, so every question has an entry.
  const answers = rows.map(
    (row) => answerEntry(questions[row.questionIndex]!, row.questionIndex, draftAt(form, row.questionIndex))!,
  )
  const note = form.globalNote.trim()
  const answer: QuestionnaireAnswer = { answers, ...(note.length > 0 ? { globalNote: note } : {}) }
  const outcome = readAnswer(questions, answer)
  return outcome.ok ? { ok: true, answer } : { ok: false, reason: outcome.reason, unanswered: [] }
}
