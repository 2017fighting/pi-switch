import {
  PROTOCOL_VERSION,
  type InteractionClosedRecord,
  type InteractionRequestRecord,
  type InteractionResultRecord,
  type PluginInteractionAnswerRequest,
  type PluginListPendingRequest,
} from "@piswitch/protocol"
import type { ComponentType } from "react"

/**
 * One attempt from this window: the free text a renderer collected, or a
 * dismissal. The plugin owns validation; the browser relays the answer
 * untouched and shows whatever verdict comes back.
 */
export type InteractionOutcome = { answer: unknown } | { cancel: true }

/** What a renderer is handed. The generic card is a renderer like any other. */
export interface InteractionRendererProps {
  request: InteractionRequestRecord
  /** This window's attempt is with the plugin: the card must not submit twice. */
  waiting: boolean
  /** The plugin's reason for refusing this window's last attempt; the card stays open. */
  rejection?: { code?: string; reason: string }
  submit(outcome: InteractionOutcome): void
}

/**
 * A renderer is matched on the exact `(kind, version)` pair: a payload whose
 * shape the renderer was not written for is never guessed at.
 */
export interface InteractionRenderer {
  kind: string
  version: number
  /**
   * The payload shape the renderer was written for, as a TypeBox schema, and the
   * answer shape it produces. Neither is enforced by the relay: a schema is how
   * the renderer says what it reads and writes, so a payload it was not written
   * for falls through to the generic card.
   */
  schema?: object
  answerSchema?: object
  Component: ComponentType<InteractionRendererProps>
}

/**
 * The renderers the web app ships, registered statically by `renderers.ts`. A
 * kind with no entry falls back to the generic card, so nothing is ever invisible.
 */
export const interactionRenderers: InteractionRenderer[] = []

export function rendererFor(
  kind: string,
  version: number,
  renderers: InteractionRenderer[] = interactionRenderers,
): InteractionRenderer | undefined {
  return renderers.find((renderer) => renderer.kind === kind && renderer.version === version)
}

/** One open interaction as the web holds it. */
export interface InteractionCardState {
  request: InteractionRequestRecord
  /** The attempt this window sent and is waiting on; the reducer keeps the first. */
  attempt?: { requestId: string }
  /** The plugin accepted this window's attempt. `closed` is still the only close. */
  accepted?: boolean
  /** The plugin refused this window's attempt; the card stays open with the reason. */
  rejection?: { code?: string; reason: string }
}

export type InteractionState = InteractionCardState[]

export const emptyInteractions: InteractionState = []

function replaceCard(
  state: InteractionState,
  interactionId: string,
  update: (card: InteractionCardState) => InteractionCardState,
): InteractionState {
  const index = state.findIndex((card) => card.request.interactionId === interactionId)
  if (index < 0) return state
  const next = [...state]
  next[index] = update(state[index]!)
  return next
}

/**
 * A request opens a card. The first request for an id wins: a replay — the
 * cache answering `listPending` after the live frame already arrived, or a
 * duplicate the plugin was told to refuse — changes nothing.
 */
export function applyRequest(state: InteractionState, request: InteractionRequestRecord): InteractionState {
  if (state.some((card) => card.request.interactionId === request.interactionId)) return state
  return [...state, { request }]
}

/** The reply to `plugin.listPending`: every request the extension still holds, oldest first. */
export function applyPending(state: InteractionState, requests: InteractionRequestRecord[]): InteractionState {
  let next = state
  for (const request of requests) next = applyRequest(next, request)
  return next
}

/**
 * The machine's corrected open set after a reattach: the cards it names are the
 * cards there are. One opened while the socket was down appears, one answered
 * at the terminal meanwhile disappears, and a card that is still open keeps its
 * attempt and its rejection so a person's typing is not thrown away.
 */
export function applyPendingSet(
  state: InteractionState,
  requests: InteractionRequestRecord[],
): InteractionState {
  const open = new Map(state.map((card) => [card.request.interactionId, card]))

  const next = requests.map((request) => {
    const existing = open.get(request.interactionId)
    if (!existing) return { request }
    return existing.request === request ? existing : { ...existing, request }
  })

  const unchanged = next.length === state.length && next.every((card, index) => card === state[index])
  return unchanged ? state : next
}

/**
 * This window's attempt is with the plugin. A second submit while it waits is
 * ignored: first answer wins, and the card must not race itself.
 */
export function markAttempt(
  state: InteractionState,
  interactionId: string,
  requestId: string,
): InteractionState {
  const card = state.find((entry) => entry.request.interactionId === interactionId)
  if (!card || card.attempt || card.accepted) return state
  return replaceCard(state, interactionId, () => ({ request: card.request, attempt: { requestId } }))
}

/**
 * The plugin's verdict on one attempt. A verdict for another window's attempt
 * is not this card's business. `ok: false` clears the attempt so the human can
 * try again, and shows the reason inline; the card stays open either way.
 */
export function applyResult(state: InteractionState, result: InteractionResultRecord): InteractionState {
  const index = state.findIndex((card) => card.request.interactionId === result.interactionId)
  if (index < 0) return state

  const card = state[index]!
  if (result.requestId !== undefined && card.attempt?.requestId !== result.requestId) return state

  if (result.ok) {
    const next = [...state]
    next[index] = { request: card.request, accepted: true }
    return next
  }

  const next = [...state]
  next[index] = {
    request: card.request,
    rejection: {
      ...(result.code ? { code: result.code } : {}),
      reason: result.reason ?? result.code ?? "The plugin refused the answer.",
    },
  }
  return next
}

/** The authoritative close: the plugin said how this interaction ended. */
export function applyClosed(state: InteractionState, closed: InteractionClosedRecord): InteractionState {
  if (!state.some((card) => card.request.interactionId === closed.interactionId)) return state
  return state.filter((card) => card.request.interactionId !== closed.interactionId)
}

/** A relayed request the server could not deliver: fail this window's attempt now. */
export function applyRelayError(state: InteractionState, requestId: string, code: string): InteractionState {
  const index = state.findIndex((card) => card.attempt?.requestId === requestId)
  if (index < 0) return state

  const next = [...state]
  next[index] = {
    request: state[index]!.request,
    rejection: { code, reason: relayFailureReason(code) },
  }
  return next
}

function relayFailureReason(code: string): string {
  if (code === "instance_not_found") {
    return "The instance is no longer connected, so the answer could not be delivered."
  }
  return `The answer could not be delivered (${code}).`
}

/** A browser's free-text answer for one open interaction. */
export function answerRequest(
  instanceId: string,
  interactionId: string,
  requestId: string,
  answer: unknown,
): PluginInteractionAnswerRequest {
  return {
    v: PROTOCOL_VERSION,
    type: "plugin.interaction.answer",
    instanceId,
    payload: { interactionId, requestId, answer },
  }
}

/** A browser dismissing a card: an accepted attempt that settles as canceled. */
export function cancelRequest(
  instanceId: string,
  interactionId: string,
  requestId: string,
): PluginInteractionAnswerRequest {
  return {
    v: PROTOCOL_VERSION,
    type: "plugin.interaction.answer",
    instanceId,
    payload: { interactionId, requestId, cancel: true },
  }
}

/** Ask the instance what it still holds; the extension answers from its cache. */
export function listPendingRequest(instanceId: string, requestId: string): PluginListPendingRequest {
  return { v: PROTOCOL_VERSION, type: "plugin.listPending", instanceId, requestId }
}
