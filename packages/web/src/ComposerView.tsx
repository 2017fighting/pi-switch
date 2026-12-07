import { useRef, useState, type FormEvent, type KeyboardEvent } from "react"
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
  onSend(action: ComposerAction, text: string): void
  onAbort(): void
  /** Ask the machine to walk its cwd for one `@` prefix. */
  onQueryFiles?(prefix: string): void
}

/** The open completion popup: what is being completed and which rail is picked. */
interface Popup {
  trigger: CompletionTrigger
  index: number
}

interface PopupRow {
  label: string
  description?: string
}

function rowsFor(
  trigger: CompletionTrigger,
  completion: InstanceCompletion | undefined,
  fileCompletion: FileCompletion | undefined,
): PopupRow[] {
  if (trigger.kind === "command") {
    return matchCommands(completion?.commands ?? [], trigger.prefix.slice(1)).map((item) => ({
      label: item.label,
      ...(item.description ? { description: item.description } : {}),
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

/** The one input surface: send while idle, steer or queue while a run streams. */
export function Composer({
  actions,
  streaming,
  queue,
  disabled = false,
  notice,
  completion,
  fileCompletion,
  onSend,
  onAbort,
  onQueryFiles,
}: ComposerProps) {
  const [text, setText] = useState("")
  const [popup, setPopup] = useState<Popup | undefined>(undefined)
  const [refusal, setRefusal] = useState<string | undefined>(undefined)
  const caret = useRef(0)
  const input = useRef<HTMLTextAreaElement>(null)
  const primary = actions[0]?.action ?? "send"

  const rows = popup ? rowsFor(popup.trigger, completion, fileCompletion) : []
  const selected = popup && rows.length > 0 ? Math.min(popup.index, rows.length - 1) : -1

  /**
   * Recompute the popup for the text before the caret. A file prefix that is
   * new asks the machine for its walk; commands and models come from the pushed
   * lists, so they never cost a round-trip.
   */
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
    // A directory keeps its trailing slash, so the next segment completes too.
    refresh(applied.text, applied.caret)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!popup || rows.length === 0) return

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
    }
  }

  const submit = (action: ComposerAction) => {
    const message = text.trim()
    if (message.length === 0 || disabled) return

    // A command the browser does not recognise is refused here, with the reason,
    // and its text stays in the composer.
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

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    submit(primary)
  }

  const shown = refusal ? { tone: "error" as const, text: refusal } : notice

  return (
    <form className="composer" onSubmit={onSubmit}>
      {disabled ? <p className="composer-hint">read-only while stale</p> : null}

      {queue.steering.length > 0 || queue.followUp.length > 0 ? (
        <p className="composer-queue">
          {queue.steering.length > 0 ? <span>Steering: {queue.steering.join(" · ")}</span> : null}
          {queue.followUp.length > 0 ? <span>Follow-up: {queue.followUp.join(" · ")}</span> : null}
        </p>
      ) : null}

      {popup && rows.length > 0 ? (
        <ul className="completion-popup" role="listbox" aria-label="Completions">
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
              <span className="completion-label">{row.label}</span>
              {row.description ? <span className="completion-description">{row.description}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {popup?.trigger.kind === "file" && fileCompletion?.truncated && fileCompletion.prefix === popup.trigger.prefix ? (
        <p className="composer-hint">More matches on disk than fit here; keep typing.</p>
      ) : null}

      <label className="composer-label" htmlFor="composer-input">
        Message {streaming ? "to the running turn" : "to start a turn"}
      </label>
      <textarea
        id="composer-input"
        ref={input}
        className="composer-input"
        value={text}
        rows={2}
        disabled={disabled}
        placeholder={streaming ? "Steer it, or queue a follow-up…" : "Ask pi to do something…"}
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
        {actions.map((spec) => (
          <button
            key={spec.action}
            type={spec.action === primary ? "submit" : "button"}
            className="composer-send"
            data-action={spec.action}
            disabled={disabled}
            onClick={spec.action === primary ? undefined : () => submit(spec.action)}
          >
            {spec.label}
          </button>
        ))}
        <button
          type="button"
          className="composer-abort"
          disabled={disabled || !streaming}
          onClick={onAbort}
        >
          Abort
        </button>
      </div>

      {shown ? (
        <p className="composer-notice" data-tone={shown.tone} role="status">
          {shown.text}
        </p>
      ) : null}
    </form>
  )
}
