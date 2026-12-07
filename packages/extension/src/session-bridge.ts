import { PROTOCOL_VERSION, type RecordOrigin, type SessionEvent } from "@piswitch/protocol"
import {
  projectCompaction,
  projectDelta,
  projectMessage,
  projectToolEnd,
  projectToolStart,
  projectToolUpdate,
  type CompactionReason,
  type DeltaEvent,
  type MessageLike,
  type ToolEvent,
} from "./project"

/**
 * What pi tells an extension, reduced to the events this bridge projects.
 *
 * Deliberately absent, because the web never draws them: `auto_retry_start`,
 * `auto_retry_end`, `summarization_retry_scheduled` (retry chatter),
 * `bash_execution_update` (the tool record already carries bash) and
 * `session_info_changed` (that is `instance.updated`, sent by the connection).
 *
 * Compaction is projected from pi's `session_before_compact` / `session_compact`
 * / `session_compact_failed`, which are the extension-visible form of the
 * session's `compaction_start` / `compaction_end` (pi exposes no extension event
 * under those names).
 */
export type ProjectablePiEvent =
  | { type: "message_update"; assistantMessageEvent: DeltaEvent }
  | { type: "message_end"; message: MessageLike; origin?: RecordOrigin }
  | ToolEvent
  | { type: "agent_start" }
  | { type: "agent_end" }
  | { type: "agent_settled"; aborted?: boolean }
  | { type: "compaction_start"; reason: CompactionReason; willRetry?: boolean }
  | {
      type: "compaction_end"
      reason: CompactionReason
      willRetry?: boolean
      entryId?: string
      summary?: string
      firstKeptEntryId?: string
    }
  | {
      type: "compaction_failed"
      reason: CompactionReason
      willRetry?: boolean
      aborted?: boolean
      errorMessage?: string
    }
  | { type: "thinking_level_select"; level: string }

export interface SessionBridgeOptions {
  send(frame: SessionEvent): void
}

/**
 * Translates pi's events into projected session frames. It never forwards a pi
 * event: every frame here is built field by field from the projection.
 */
export class SessionBridge {
  readonly #send: (frame: SessionEvent) => void

  constructor(options: SessionBridgeOptions) {
    this.#send = options.send
  }

  /** Project one pi event. Returns false when it carries nothing the web draws. */
  handle(event: ProjectablePiEvent): boolean {
    switch (event.type) {
      case "message_update": {
        const delta = projectDelta(event.assistantMessageEvent)
        if (!delta) return false
        this.#send({ v: PROTOCOL_VERSION, type: "session.message_delta", ...delta })
        return true
      }

      case "message_end": {
        const record = projectMessage(event.message, undefined, {
          ...(event.origin ? { origin: event.origin } : {}),
        })
        if (!record) return false
        this.#send({ v: PROTOCOL_VERSION, type: "session.message", record })
        return true
      }

      case "tool_execution_start":
        this.#send({ v: PROTOCOL_VERSION, type: "session.tool", ...projectToolStart(event) })
        return true

      case "tool_execution_update":
        this.#send({ v: PROTOCOL_VERSION, type: "session.tool", ...projectToolUpdate(event) })
        return true

      case "tool_execution_end":
        this.#send({ v: PROTOCOL_VERSION, type: "session.tool", ...projectToolEnd(event) })
        return true

      case "agent_start":
        this.#send({ v: PROTOCOL_VERSION, type: "session.run", phase: "start" })
        return true

      case "agent_end":
        this.#send({ v: PROTOCOL_VERSION, type: "session.run", phase: "end" })
        return true

      case "agent_settled":
        this.#send({
          v: PROTOCOL_VERSION,
          type: "session.run",
          phase: "settled",
          ...(typeof event.aborted === "boolean" ? { aborted: event.aborted } : {}),
        })
        return true

      case "compaction_start":
        this.#send({
          v: PROTOCOL_VERSION,
          type: "session.compaction",
          ...projectCompaction({ phase: "start", reason: event.reason, willRetry: event.willRetry }),
        })
        return true

      case "compaction_end":
        this.#send({
          v: PROTOCOL_VERSION,
          type: "session.compaction",
          ...projectCompaction({
            phase: "end",
            reason: event.reason,
            willRetry: event.willRetry,
            entryId: event.entryId,
            summary: event.summary,
            firstKeptEntryId: event.firstKeptEntryId,
          }),
        })
        return true

      case "compaction_failed":
        this.#send({
          v: PROTOCOL_VERSION,
          type: "session.compaction",
          ...projectCompaction({
            phase: "end",
            reason: event.reason,
            willRetry: event.willRetry,
            aborted: event.aborted,
            errorMessage: event.errorMessage,
          }),
        })
        return true

      case "thinking_level_select":
        this.#send({ v: PROTOCOL_VERSION, type: "session.thinking_level", level: event.level })
        return true
    }
  }
}
