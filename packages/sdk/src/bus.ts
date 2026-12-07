import type {
  InteractionAnswerRecord,
  InteractionClosedRecord,
  InteractionRequestRecord,
  InteractionResultRecord,
} from "@piswitch/protocol"

/**
 * The channels the SDK and the pi-switch extension meet on. These are the SDK's
 * own implementation detail, not a public contract: a plugin only ever sees
 * `createPiSwitch(pi)`, so the names may change without breaking one.
 *
 * Naming follows the one-envelope family rule: `piswitch:<capability>` with a
 * `type` discriminator inside, so a second capability is additive.
 */
export const INTERACTION_CHANNEL = "piswitch:interaction" as const

/** The extension announces whether it is on this bus; the SDK's `available` is live. */
export const AVAILABILITY_CHANNEL = "piswitch:availability" as const

/** How many browsers are attached to this instance (#21 wires the server side). */
export const PRESENCE_CHANNEL = "piswitch:presence" as const

/** An ask made before the extension announced pings it, so an early plugin still works. */
export const PROBE_CHANNEL = "piswitch:probe" as const

/** The slice of `pi.events` the SDK binds; pi's own `EventBus` satisfies it. */
export interface Bus {
  emit(channel: string, data: unknown): void
  on(channel: string, handler: (data: unknown) => void): () => void
}

/** One attempt from a window, with the extension hop's optional cancel flag. */
export type InteractionBusAnswer = InteractionAnswerRecord & { cancel?: boolean }

/**
 * The four records on the interaction channel. `request` and `closed` bracket an
 * interaction; `result` is one verdict per answer attempt. The records ride the
 * wire as opaque `plugin.*` payloads.
 */
export type InteractionBusMessage =
  | { type: "request"; request: InteractionRequestRecord }
  | { type: "answer"; answer: InteractionBusAnswer }
  | { type: "result"; result: InteractionResultRecord }
  | { type: "closed"; closed: InteractionClosedRecord }

/** The extension's availability announcement. */
export interface AvailabilityAnnouncement {
  available: boolean
}

/** How many web clients are subscribed to this instance. */
export interface PresenceAnnouncement {
  remoteClients: number
}

export function isInteractionMessage(data: unknown): data is InteractionBusMessage {
  return typeof data === "object" && data !== null && typeof (data as { type?: unknown }).type === "string"
}
