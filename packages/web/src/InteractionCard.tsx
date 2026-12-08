import { useState } from "react"
import {
  rendererFor,
  type InteractionCardState,
  type InteractionOutcome,
  type InteractionRendererProps,
} from "./interactions"

/**
 * The generic, fail-closed card: no renderer was written for this exact
 * `(kind, version)`, so the raw payload is shown and a free-text answer is the
 * only affordance. Uses the prototype `.interaction` card + sticky `.ic-foot`.
 */
export function GenericInteractionCard({ request, waiting, rejection, submit }: InteractionRendererProps) {
  const [text, setText] = useState("")
  const answer = text.trim()

  return (
    <article className="interaction" data-kind={request.kind} data-version={request.version}>
      <div className="ic-head">
        <div className="ic-head-left">
          <span className="pill skill">{request.kind}</span>
          <span>version {request.version}</span>
        </div>
        <span className="muted mono">id: {request.interactionId} · either window</span>
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!waiting && answer.length > 0) submit({ answer })
        }}
      >
        <div className="ic-body">
          <h3 className="ic-question-title">A plugin is asking</h3>
          <p className="muted" style={{ fontSize: "var(--text-xs)" }}>
            No renderer matches this question, so the payload is shown as the plugin sent it.
          </p>
          <pre className="interaction-payload">{JSON.stringify(request.payload, null, 2)}</pre>

          {rejection ? (
            <div className="ic-validation-err" role="alert">
              <span aria-hidden="true">✗</span>
              <span>
                {rejection.code ? <code>{rejection.code}</code> : null} {rejection.reason}
              </span>
            </div>
          ) : null}

          <div className="ic-freetext">
            <label className="ic-label" htmlFor={`interaction-answer-${request.interactionId}`}>
              Your answer
            </label>
            <textarea
              id={`interaction-answer-${request.interactionId}`}
              className="ic-textarea"
              value={text}
              disabled={waiting}
              rows={2}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
        </div>

        <div className="ic-foot">
          <span className="muted" style={{ fontSize: "0.72rem" }}>
            First answer wins — terminal dialog closes automatically
          </span>
          <div className="composer-btns">
            <button
              type="button"
              className="btn interaction-cancel"
              disabled={waiting}
              onClick={() => submit({ cancel: true })}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn primary interaction-submit"
              disabled={waiting || answer.length === 0}
            >
              {waiting ? "Waiting for the plugin…" : "Submit answer"}
            </button>
          </div>
        </div>
      </form>
    </article>
  )
}

export interface InteractionCardsProps {
  cards: InteractionCardState[]
  onSubmit(card: InteractionCardState, outcome: InteractionOutcome): void
}

/**
 * Every open interaction for the selected instance, docked above the composer.
 * A card closes only on the plugin's own `closed`.
 */
export function InteractionCards({ cards, onSubmit }: InteractionCardsProps) {
  if (cards.length === 0) return null

  return (
    <section className="interaction-dock" aria-label="Pending questions">
      {cards.map((card) => {
        const Component = rendererFor(card.request.kind, card.request.version)?.Component ?? GenericInteractionCard
        const waiting = card.attempt !== undefined || card.accepted === true
        return (
          <Component
            key={card.request.interactionId}
            request={card.request}
            waiting={waiting}
            {...(card.rejection ? { rejection: card.rejection } : {})}
            submit={(outcome) => onSubmit(card, outcome)}
          />
        )
      })}
    </section>
  )
}
