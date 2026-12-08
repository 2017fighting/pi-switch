import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react"
import type { CompletionFileItem } from "@piswitch/protocol"
import {
  applyCommand,
  applyFileItem,
  commandRefusal,
  detectTrigger,
  matchCommands,
  type CompletionItem,
  type CompletionTrigger,
  type FileCompletion,
  type InstanceCompletion,
} from "./completion"
import type { ComposerAction, ComposerActionSpec } from "./composer"
import type { TranscriptQueue } from "./transcript"

export interface ComposerNotice {
  tone: "info" | "error"
  text: string
}

export interface ComposerProps {
  actions: ComposerActionSpec[]
  streaming: boolean
  queue: TranscriptQueue
  /** An instance that is stale is read-only until it comes back. */
  disabled?: boolean
  notice?: ComposerNotice
  /** The selected instance's bounded lists, for the `/` popup and refusal. */
  completion?: InstanceCompletion
  /** The answer to the last `@` query, if it is still current. */
  fileCompletion?: FileCompletion
  modelLabel?: string | undefined
  thinkingLevel?: string | undefined
  cwdLabel?: string | undefined
  onSend(action: ComposerAction, text: string): void
  onAbort(): void
  /** Ask the machine to walk its cwd for one `@` prefix. */
  onQueryFiles?(prefix: string): void
  /** Pre-fill and focus the composer (e.g. forked user message after `/fork`). */
  prefill?: { id: number; text: string }
}

interface Popup {
  trigger: CompletionTrigger
  index: number
}

interface PopupRow {
  label: string
  description?: string
  badge?: { text: string; tone: "neutral" | "skill" | "gone" }
}

function rowsFor(
  trigger: CompletionTrigger,
  completion: InstanceCompletion | undefined,
  fileCompletion: FileCompletion | undefined,
): PopupRow[] {
  if (trigger.kind === "command") {
    return matchCommands(completion?.commands ?? [], trigger.prefix.slice(1)).map((item) => ({
      label: `/${item.label}`,
      ...(item.description ? { description: item.description } : {}),
      badge: item.value.startsWith("skill:")
        ? { text: "skill", tone: "skill" }
        : item.value === "quit" || item.value === "new"
          ? { text: "built-in", tone: "gone" }
          : { text: "built-in", tone: "neutral" },
    }))
  }

  if (!fileCompletion || fileCompletion.prefix !== trigger.prefix) return []
  return fileCompletion.items.map((item) => ({
    label: item.label,
    ...(item.path !== item.label ? { description: item.path } : {}),
  }))
}

function itemsFor(
  trigger: CompletionTrigger,
  completion: InstanceCompletion | undefined,
  fileCompletion: FileCompletion | undefined,
): Array<CompletionItem | CompletionFileItem> {
  if (trigger.kind === "command") return matchCommands(completion?.commands ?? [], trigger.prefix.slice(1))
  if (!fileCompletion || fileCompletion.prefix !== trigger.prefix) return []
  return fileCompletion.items
}

export function Composer({
  actions,
  streaming,
  queue,
  disabled = false,
  notice,
  completion,
  fileCompletion,
  modelLabel,
  thinkingLevel,
  cwdLabel,
  onSend,
  onAbort,
  onQueryFiles,
  prefill,
}: ComposerProps) {
  const [text, setText] = useState("")
  const [popup, setPopup] = useState<Popup | undefined>(undefined)
  const [refusal, setRefusal] = useState<string | undefined>(undefined)
  const caret = useRef(0)
  const input = useRef<HTMLTextAreaElement>(null)
  const lastPrefillId = useRef<number | undefined>(undefined)
  const primary = actions[0]?.action ?? "send"

  useEffect(() => {
    if (!prefill || lastPrefillId.current === prefill.id) return
    lastPrefillId.current = prefill.id
    setText(prefill.text)
    caret.current = prefill.text.length
    setPopup(undefined)
    setRefusal(undefined)
    setTimeout(() => {
      const el = input.current
      if (!el) return
      el.focus()
      el.setSelectionRange(prefill.text.length, prefill.text.length)
    }, 0)
  }, [prefill])

  const rows = popup ? rowsFor(popup.trigger, completion, fileCompletion) : []
  const selected = popup && rows.length > 0 ? Math.min(popup.index, rows.length - 1) : -1

  const refresh = (value: string, position: number) => {
    caret.current = position
    const trigger = detectTrigger(value, position)
    if (!trigger) {
      setPopup(undefined)
      return
    }
    if (trigger.kind === "file" && fileCompletion?.prefix !== trigger.prefix) {
      onQueryFiles?.(trigger.prefix)
    }
    setPopup({ trigger, index: 0 })
  }

  const accept = (trigger: CompletionTrigger, item: CompletionItem | CompletionFileItem) => {
    if (trigger.kind === "command") {
      const applied = applyCommand(text, caret.current, trigger, item as CompletionItem)
      setText(applied.text)
      caret.current = applied.caret
      setPopup(undefined)
      setTimeout(() => input.current?.setSelectionRange(applied.caret, applied.caret), 0)
      return
    }

    const applied = applyFileItem(text, caret.current, trigger, item as CompletionFileItem)
    setText(applied.text)
    caret.current = applied.caret
    setTimeout(() => input.current?.setSelectionRange(applied.caret, applied.caret), 0)
    refresh(applied.text, applied.caret)
  }

  const submit = (action: ComposerAction) => {
    const message = text.trim()
    if (message.length === 0 || disabled) return

    const blocked = commandRefusal(message, completion?.commands ?? [])
    if (blocked) {
      setRefusal(blocked)
      return
    }

    onSend(action, message)
    setText("")
    setPopup(undefined)
    setRefusal(undefined)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (popup && rows.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault()
        setPopup({ ...popup, index: (selected + 1) % rows.length })
        return
      }
      if (event.key === "ArrowUp") {
        event.preventDefault()
        setPopup({ ...popup, index: (selected - 1 + rows.length) % rows.length })
        return
      }
      if (event.key === "Escape") {
        event.preventDefault()
        setPopup(undefined)
        return
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault()
        const item = itemsFor(popup.trigger, completion, fileCompletion)[selected]
        if (item) accept(popup.trigger, item)
        return
      }
    }

    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault()
      submit(primary)
    }
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    submit(primary)
  }

  const shown = refusal ? { tone: "error" as const, text: refusal } : notice
  const placeholder = disabled
    ? "Read-only while instance is stale — waiting for heartbeat…"
    : streaming
      ? "Steer it, queue a follow-up, or type / or @…"
      : "Message pi, type / for commands & skills, or @ to attach files…"

  return (
    <div className="composer-wrap">
      <form className="composer-inner" onSubmit={onSubmit}>
        {popup && rows.length > 0 ? (
          <div className="completion-popup">
            <div className="completion-head">
              <span>
                {popup.trigger.kind === "command"
                  ? "Commands, skills & templates"
                  : `Files under ${cwdLabel ?? "working directory"}`}
              </span>
              <span className="mono">{popup.trigger.kind === "command" ? "/" : `@${popup.trigger.prefix}`}</span>
            </div>
            <ul
              className="completion-list"
              role="listbox"
              aria-label={popup.trigger.kind === "command" ? "Slash command completions" : "File path completions"}
            >
              {rows.map((row, index) => (
                <li
                  key={`${popup.trigger.kind}-${index}-${row.label}`}
                  role="option"
                  aria-selected={index === selected}
                  data-selected={index === selected}
                  className="completion-item"
                  onMouseDown={(event) => {
                    event.preventDefault()
                    const item = itemsFor(popup.trigger, completion, fileCompletion)[index]
                    if (item) accept(popup.trigger, item)
                  }}
                >
                  <div className="completion-item-main">
                    <span className="completion-name">{row.label}</span>
                    {row.description ? <span className="completion-desc">{row.description}</span> : null}
                  </div>
                  {row.badge ? <span className={`pill ${row.badge.tone}`}>{row.badge.text}</span> : null}
                </li>
              ))}
            </ul>
            <div className="completion-foot">
              <span>↑↓ select</span>
              <span>Tab / Enter insert</span>
              <span>Esc dismiss</span>
              {popup.trigger.kind === "file" &&
              fileCompletion?.truncated &&
              fileCompletion.prefix === popup.trigger.prefix ? (
                <span>More matches on disk — keep typing</span>
              ) : null}
            </div>
          </div>
        ) : null}

        {queue.steering.length > 0 || queue.followUp.length > 0 ? (
          <p className="composer-queue">
            {queue.steering.length > 0 ? <span>Steering: {queue.steering.join(" · ")}</span> : null}
            {queue.followUp.length > 0 ? <span>Follow-up: {queue.followUp.join(" · ")}</span> : null}
          </p>
        ) : null}

        <div className={`composer-box ${disabled ? "is-disabled" : ""}`.trim()}>
          <label className="visually-hidden" htmlFor="composer-input">
            Message {streaming ? "to the running turn" : "to start a turn"}
          </label>
          <textarea
            id="composer-input"
            ref={input}
            className="composer-textarea"
            value={text}
            rows={2}
            disabled={disabled}
            placeholder={placeholder}
            onChange={(event) => {
              const value = event.target.value
              setText(value)
              setRefusal(undefined)
              refresh(value, event.target.selectionStart ?? value.length)
            }}
            onKeyDown={onKeyDown}
            onKeyUp={(event) => {
              caret.current = event.currentTarget.selectionStart ?? caret.current
            }}
            onSelect={(event) => {
              caret.current = event.currentTarget.selectionStart ?? caret.current
            }}
          />

          <div className="composer-actions">
            <div className="composer-hints">
              {disabled ? (
                <span>read-only while stale</span>
              ) : (
                <>
                  <span className="mono">/</span>
                  <span>commands</span>
                  <span>·</span>
                  <span className="mono">@</span>
                  <span>files</span>
                  {modelLabel ? (
                    <>
                      <span>·</span>
                      <span>
                        {modelLabel}
                        {thinkingLevel ? ` (${thinkingLevel})` : ""}
                      </span>
                    </>
                  ) : null}
                </>
              )}
            </div>

            <div className="composer-btns">
              <button
                type="button"
                className="composer-abort"
                disabled={disabled || !streaming}
                onClick={onAbort}
              >
                Abort
              </button>
              {actions.map((spec) => (
                <button
                  key={spec.action}
                  type={spec.action === primary ? "submit" : "button"}
                  className={spec.action === primary ? "btn primary composer-send" : "btn composer-send"}
                  data-action={spec.action}
                  disabled={disabled}
                  onClick={spec.action === primary ? undefined : () => submit(spec.action)}
                >
                  {spec.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {shown ? (
          <p className="composer-notice" data-tone={shown.tone} role="status">
            {shown.text}
          </p>
        ) : null}
      </form>
    </div>
  )
}
