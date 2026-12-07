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
 * only affordance. It is the fallback, never the empty screen.
 */
export function GenericInteractionCard({ request, waiting, rejection, submit }: InteractionRendererProps) {
  const [text, setText] = useState("")
  const answer = text.trim()

  return (
    <article className="interaction" data-kind={request.kind} data-version={request.version}>
      <header className="interaction-header">
        <div>
          <h3 className="interaction-title">A plugin is asking</h3>
          <p className="interaction-kind">
            <code>{request.kind}</code> · version {request.version}
          </p>
        </div>
      </header>

      <p className="interaction-note">
        No renderer matches this question, so the payload is shown as the plugin sent it.
      </p>
      <pre className="interaction-payload">{JSON.stringify(request.payload, null, 2)}</pre>

      {rejection ? (
        <p className="interaction-rejection" role="alert">
          {rejection.code ? <code>{rejection.code}</code> : null} {rejection.reason}
        </p>
      ) : null}

      <form
        className="interaction-answer"
        onSubmit={(event) => {
          event.preventDefault()
          if (!waiting && answer.length > 0) submit({ answer })
        }}
      >
        <label className="interaction-label" htmlFor={`interaction-answer-${request.interactionId}`}>
          Your answer
        </label>
        <textarea
          id={`interaction-answer-${request.interactionId}`}
          className="interaction-text"
          value={text}
          disabled={waiting}
          rows={2}
          onChange={(event) => setText(event.target.value)}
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
          <button type="submit" className="btn interaction-submit" disabled={waiting || answer.length === 0}>
            {waiting ? "Waiting for the plugin…" : "Submit answer"}
          </button>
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
 * Every open interaction for the selected instance. A card closes only on the
 * plugin's own `closed`, so a rejection stays visible and a verdict is never
 * guessed from the absence of a frame.
 */
export function InteractionCards({ cards, onSubmit }: InteractionCardsProps) {
  if (cards.length === 0) return null

  return (
    <section className="interactions" aria-label="Pending questions">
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
