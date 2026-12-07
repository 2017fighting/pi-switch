import type {
  InteractionClosedRecord,
  InteractionRequestRecord,
  InteractionResultRecord,
} from "@piswitch/protocol"
import {
  AVAILABILITY_CHANNEL,
  INTERACTION_CHANNEL,
  PRESENCE_CHANNEL,
  PROBE_CHANNEL,
  isInteractionMessage,
  type AvailabilityAnnouncement,
  type Bus,
  type InteractionBusAnswer,
  type PresenceAnnouncement,
} from "./bus"

export {
  AVAILABILITY_CHANNEL,
  INTERACTION_CHANNEL,
  PRESENCE_CHANNEL,
  PROBE_CHANNEL,
  isInteractionMessage,
  type AvailabilityAnnouncement,
  type Bus,
  type InteractionBusAnswer,
  type InteractionBusMessage,
  type PresenceAnnouncement,
} from "./bus"

/** Why a plugin's interaction ended. `timeout` is the plugin's own deadline, never the SDK's. */
export type InteractionResolution = InteractionClosedRecord["resolution"]

/** Which window settled it: the terminal (`local`) or the web (`remote`). */
export type InteractionSource = NonNullable<InteractionClosedRecord["source"]>

/** What a plugin's `validate` says about one attempt. */
export type InteractionVerdict = { ok: true } | { ok: false; code: string; reason: string }

/**
 * What happened to one interaction, from the asking plugin's point of view.
 *
 * `ok: true` means the SDK accepted an answer from the web. Every other outcome
 * is `ok: false` and names why: `unsupported` (no pi-switch extension on this
 * bus), `unsupported_bus` (a session the extension cannot serve, such as a
 * workflow child lane), `duplicate_id` (the id was already open), or a
 * resolution the plugin assigned when it closed the interaction itself.
 */
export type InteractionSettled =
  | { ok: true; answer: unknown; source?: InteractionSource }
  | { ok: false; resolution: InteractionResolution; code?: string; source?: InteractionSource }

export interface AskInteraction {
  /** `"<plugin-package>:<interaction-name>"`; the web matches a renderer on the exact pair. */
  kind: string
  /** The payload shape's version, an integer ≥ 1. */
  version: number
  /** Opaque JSON: the SDK never inspects it, and neither does the extension or the server. */
  payload: unknown
  /**
   * Optional TypeBox schema for the answer. The SDK never enforces it: it exists
   * so the renderer can pre-check before asking the plugin.
   */
  answerSchema?: unknown
  /**
   * The plugin's verdict on an answer, run before anything settles. `ok: false`
   * emits the code and reason to that client and keeps the interaction open.
   */
  validate?: (answer: unknown) => InteractionVerdict | Promise<InteractionVerdict>
}

export interface InteractionHandle {
  /** Minted by the SDK, unique among the open interactions of this session. */
  interactionId: string
  /**
   * The one close. The plugin emits it from its `finally`, with the resolution it
   * reached and, when it knows, which window reached it. Calling it twice emits
   * nothing the second time.
   */
  close(resolution: InteractionResolution, options?: { source?: InteractionSource }): void
  /** Resolves exactly once and never rejects. */
  settled: Promise<InteractionSettled>
}

/** The pi surface the SDK binds: the shared bus and the session lifecycle. */
export interface PiSwitchHost {
  readonly events: Bus
  on(event: "session_start", handler: (event: { reason: string }, ctx: { mode: string }) => void): () => void
  on(event: "session_shutdown", handler: (event: { reason: string }, ctx: { mode: string }) => void): () => void
}

/** The entire plugin-facing surface. */
export interface PiSwitch {
  /** A live probe: true while a pi-switch extension is on this bus. */
  readonly available: boolean
  /** True while at least one web client is attached to this instance. */
  hasRemoteClient(): boolean
  readonly interaction: {
    ask(request: AskInteraction): InteractionHandle
  }
}

export interface PiSwitchOptions {
  /** How long an ask waits for an unannounced extension before giving up. */
  probeTimeoutMs?: number
  /** uuid generation seam; production always mints a fresh UUID. */
  mintInteractionId?: () => string
}

/**
 * The session modes a pi-switch instance can be attached to. A TUI pi is the
 * only one: `print`, `json` and `rpc` pi processes never show a web client.
 */
const SERVED_MODE = "tui"

const DEFAULT_PROBE_TIMEOUT_MS = 30

type Availability = "unknown" | "yes" | "no"

interface OpenInteraction {
  request: InteractionRequestRecord
  validate?: AskInteraction["validate"]
  /** Deliver the one settlement, or refuse when the interaction is already settled. */
  accept(settled: InteractionSettled): boolean
  /** True once the plugin emitted its close, which happens exactly once. */
  closed: boolean
  /** The window that settled an accepted answer, so `closed` can report it too. */
  settledSource?: InteractionSource
}

/**
 * The plugin-facing SDK: a typed API over `pi.events` shaped for capabilities.
 * v1 ships one, `interaction`. Plugins see `createPiSwitch(pi)` and nothing
 * else — no channel names, no wire shapes, no ids.
 *
 * `ask()` mints the UUID, emits the request, routes the matching answer back to
 * the handle and enforces first-answer-wins. The plugin stays the authority: it
 * owns the payload, the `validate` verdict and the close.
 */
export function createPiSwitch(host: PiSwitchHost, options: PiSwitchOptions = {}): PiSwitch {
  const bus = host.events
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  const mint = options.mintInteractionId ?? (() => crypto.randomUUID())

  const open = new Map<string, OpenInteraction>()
  let availability: Availability = "unknown"
  let remoteClients = 0
  /** The mode of the bound session, or undefined before `session_start`. */
  let mode: string | undefined

  bus.on(AVAILABILITY_CHANNEL, (data) => {
    const announcement = data as AvailabilityAnnouncement
    if (typeof announcement?.available !== "boolean") return
    availability = announcement.available ? "yes" : "no"
  })

  bus.on(PRESENCE_CHANNEL, (data) => {
    const announcement = data as PresenceAnnouncement
    if (typeof announcement?.remoteClients === "number") remoteClients = announcement.remoteClients
  })

  bus.on(INTERACTION_CHANNEL, (data) => {
    if (!isInteractionMessage(data) || data.type !== "answer") return
    void answer(data.answer)
  })

  host.on("session_start", (_event, ctx) => {
    mode = ctx.mode
  })

  host.on("session_shutdown", () => {
    mode = undefined
  })

  /** The extension answers a probe with the availability announcement it already sends. */
  function probe(): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false
      const finish = (available: boolean) => {
        if (done) return
        done = true
        clearTimeout(timer)
        stop()
        resolve(available)
      }
      const timer = setTimeout(() => finish(false), probeTimeoutMs)
      const stop = bus.on(AVAILABILITY_CHANNEL, (data) => {
        const announcement = data as AvailabilityAnnouncement
        if (announcement?.available !== true) return
        finish(true)
      })
      bus.emit(PROBE_CHANNEL, {})
    })
  }

  function emitResult(result: InteractionResultRecord): void {
    bus.emit(INTERACTION_CHANNEL, { type: "result", result })
  }

  async function verdictFor(entry: OpenInteraction, answerValue: unknown): Promise<InteractionVerdict> {
    if (!entry.validate) return { ok: true }
    try {
      return await entry.validate(answerValue)
    } catch (error) {
      // The plugin's gate fails closed: an answer it could not check is refused.
      return {
        ok: false,
        code: "invalid_answer",
        reason: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async function answer(attempt: InteractionBusAnswer): Promise<void> {
    const { interactionId, requestId } = attempt
    const entry = open.get(interactionId)
    if (!entry) {
      emitResult({ interactionId, requestId, ok: false, code: "not_found" })
      return
    }

    if (attempt.cancel === true) {
      if (!entry.accept({ ok: false, resolution: "canceled", source: "remote" })) {
        emitResult({ interactionId, requestId, ok: false, code: "not_found" })
        return
      }
      entry.settledSource = "remote"
      emitResult({ interactionId, requestId, ok: true })
      return
    }

    // The plugin's verdict runs before anything settles: a rejection keeps the
    // card open with its reason and leaves the plugin the sole authority.
    const verdict = await verdictFor(entry, attempt.answer)
    if (!verdict.ok) {
      emitResult({ interactionId, requestId, ok: false, code: verdict.code, reason: verdict.reason })
      return
    }

    if (!entry.accept({ ok: true, answer: attempt.answer, source: "remote" })) {
      emitResult({ interactionId, requestId, ok: false, code: "not_found" })
      return
    }
    entry.settledSource = "remote"
    emitResult({ interactionId, requestId, ok: true })
  }

  function ask(request: AskInteraction): InteractionHandle {
    const interactionId = mint()
    const record: InteractionRequestRecord = {
      interactionId,
      kind: request.kind,
      version: request.version,
      payload: request.payload,
    }

    let settle: (outcome: InteractionSettled) => void = () => {}
    let settled = false
    const settledPromise = new Promise<InteractionSettled>((resolve) => {
      settle = (outcome) => {
        if (settled) return
        settled = true
        resolve(outcome)
      }
    })

    const entry: OpenInteraction = {
      request: record,
      ...(request.validate ? { validate: request.validate } : {}),
      closed: false,
      accept(outcome) {
        if (settled) return false
        // A refused duplicate must never forget the question that owns the id.
        if (open.get(interactionId) === entry) open.delete(interactionId)
        settle(outcome)
        return true
      },
    }

    const handle: InteractionHandle = {
      interactionId,
      settled: settledPromise,
      close(resolution, closeOptions) {
        if (entry.closed) return
        entry.closed = true
        const source = closeOptions?.source ?? entry.settledSource
        entry.accept({ ok: false, resolution, ...(source ? { source } : {}) })
        const closed: InteractionClosedRecord = {
          interactionId,
          resolution,
          ...(source ? { source } : {}),
        }
        bus.emit(INTERACTION_CHANNEL, { type: "closed", closed })
      },
    }

    // A workflow child lane runs on its own bus, which no pi-switch instance
    // binds: refuse at once rather than asking where nobody can answer.
    if (mode !== undefined && mode !== SERVED_MODE) {
      settle({ ok: false, resolution: "aborted", code: "unsupported_bus" })
      return handle
    }

    if (open.has(interactionId)) {
      settle({ ok: false, resolution: "aborted", code: "duplicate_id" })
      return handle
    }

    open.set(interactionId, entry)

    const announce = () => {
      if (settled) return
      bus.emit(INTERACTION_CHANNEL, { type: "request", request: record })
    }

    if (availability === "yes") {
      announce()
      return handle
    }

    // A failed probe leaves availability unknown on purpose: a plugin loaded
    // before the extension must still work once the extension arrives.
    void (availability === "no" ? Promise.resolve(false) : probe()).then((available) => {
      if (settled) return
      if (!available) {
        settle({ ok: false, resolution: "aborted", code: "unsupported" })
        return
      }
      announce()
    })

    return handle
  }

  return {
    get available() {
      return availability === "yes"
    },
    hasRemoteClient: () => remoteClients > 0,
    interaction: { ask },
  }
}
