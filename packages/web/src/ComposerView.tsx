import { useState, type FormEvent } from "react"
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
  onSend(action: ComposerAction, text: string): void
  onAbort(): void
}

/** The one input surface: send while idle, steer or queue while a run streams. */
export function Composer({ actions, streaming, queue, disabled = false, notice, onSend, onAbort }: ComposerProps) {
  const [text, setText] = useState("")
  const primary = actions[0]?.action ?? "send"

  const submit = (action: ComposerAction) => {
    const message = text.trim()
    if (message.length === 0 || disabled) return
    onSend(action, message)
    setText("")
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    submit(primary)
  }

  return (
    <form className="composer" onSubmit={onSubmit}>
      {disabled ? <p className="composer-hint">read-only while stale</p> : null}

      {queue.steering.length > 0 || queue.followUp.length > 0 ? (
        <p className="composer-queue">
          {queue.steering.length > 0 ? <span>Steering: {queue.steering.join(" · ")}</span> : null}
          {queue.followUp.length > 0 ? <span>Follow-up: {queue.followUp.join(" · ")}</span> : null}
        </p>
      ) : null}

      <label className="composer-label" htmlFor="composer-input">
        Message {streaming ? "to the running turn" : "to start a turn"}
      </label>
      <textarea
        id="composer-input"
        className="composer-input"
        value={text}
        rows={2}
        disabled={disabled}
        placeholder={streaming ? "Steer it, or queue a follow-up…" : "Ask pi to do something…"}
        onChange={(event) => setText(event.target.value)}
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

      {notice ? (
        <p className="composer-notice" data-tone={notice.tone} role="status">
          {notice.text}
        </p>
      ) : null}
    </form>
  )
}
