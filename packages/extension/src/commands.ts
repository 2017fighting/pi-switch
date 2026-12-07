import {
  ORIGIN_MARKER_TYPE,
  PROTOCOL_VERSION,
  checkRead,
  cmdAbortSchema,
  cmdPromptSchema,
  type CmdAbort,
  type CmdPrompt,
  type Envelope,
  type OriginMarker,
  type PromptAttachment,
  type PromptDisposition,
  type ResAbortEvent,
  type ResErrorEvent,
  type ResPromptEvent,
  type SessionEvent,
  type StreamingBehavior,
} from "@piswitch/protocol"
import { projectQueue } from "./project"

/** What `pi.sendUserMessage` accepts; an attachment is pi's own image content. */
export type PromptContent = string | Array<{ type: "text"; text: string } | PromptAttachment>

/** Everything the command bridge needs from pi, named so tests need no pi process. */
export interface CommandTarget {
  /** pi's own idle probe; a prompt sent while busy becomes a queue entry. */
  isIdle(): boolean
  sendUserMessage(
    content: PromptContent,
    options: { deliverAs?: StreamingBehavior; expandPromptTemplates: boolean },
  ): void
  abort(): void
  appendEntry(customType: string, data?: unknown): void
  /** The current session leaf, or null for an empty session. */
  leafId(): string | null
  /**
   * The earliest user message entry appended after `previousLeafId`, once the
   * session manager has persisted it. Undefined until then.
   */
  userEntryAfter(previousLeafId: string | null): string | undefined
}

export type CommandResponse = ResPromptEvent | ResAbortEvent | ResErrorEvent

export interface CommandBridgeOptions {
  target: CommandTarget
  send(frame: SessionEvent | CommandResponse): void
  /** Runs a task after the current tick; tests drive it explicitly. */
  schedule?: (task: () => void) => void
}

interface QueuedPrompt {
  requestId: string
  text: string
}

interface InflightPrompt {
  requestId: string
  text: string
  behavior?: StreamingBehavior
  disposition: Extract<PromptDisposition, "started" | "queued">
  /** pi's `input` handler saw the prompt, so pi did not consume it as a command. */
  seen: boolean
  /** A user message has been paired with it. */
  paired: boolean
}

/** How many macrotasks to wait for the session file to expose the new entry. */
const MARKER_READ_ATTEMPTS = 3

/**
 * The browser's write path. The web decides steer vs follow-up from its view of
 * `session.run`; this side only confirms pi is actually streaming, omits the
 * behavior when idle, and forwards pi's disposition.
 *
 * `session.queue` has no extension event in pi, so the live queue here is what
 * *this* extension queued. A terminal-typed steer is deliberately not shown:
 * under-reporting beats a drifting approximation (#15 amendment).
 */
export class CommandBridge {
  readonly #target: CommandTarget
  readonly #send: (frame: SessionEvent | CommandResponse) => void
  readonly #schedule: (task: () => void) => void
  #inflight: InflightPrompt[] = []
  #queue: { steering: QueuedPrompt[]; followUp: QueuedPrompt[] } = { steering: [], followUp: [] }

  constructor(options: CommandBridgeOptions) {
    this.#target = options.target
    this.#send = options.send
    this.#schedule = options.schedule ?? ((task) => setTimeout(task, 0))
  }

  /** Dispatch one command frame relayed by the server. Unknown types are ignored. */
  handleFrame(frame: Envelope): void {
    if (frame.type === "cmd.prompt") {
      if (checkRead(cmdPromptSchema, frame)) this.#prompt(frame as CmdPrompt)
      return
    }

    if (frame.type === "cmd.abort") {
      if (checkRead(cmdAbortSchema, frame)) this.#abort(frame as CmdAbort)
    }
  }

  /**
   * pi's `input` event tells us a prompt reached the message pipeline. Our own
   * prompts arrive with `source: "extension"`; an extension command never does,
   * which is how `handled` is told apart from `started`/`queued`.
   */
  handleInput(event: { source: string }): void {
    if (event.source !== "extension") return
    const inflight = this.#inflight.find((prompt) => !prompt.seen && !prompt.paired)
    if (inflight) inflight.seen = true
  }

  /**
   * Pair an arriving user entry with the oldest matching web prompt and schedule
   * the origin marker. The entry id is only observable a macrotask later, so the
   * marker is written then, carrying that id. Terminal input returns undefined.
   */
  handleMessageEnd(message: { role: string; content?: unknown }): { requestId: string } | undefined {
    if (message.role !== "user") return undefined

    const text = messageText(message.content)
    const inflight = this.#inflight.find(
      (prompt) => prompt.seen && !prompt.paired && prompt.text === text,
    )
    if (!inflight) return undefined

    inflight.paired = true
    if (inflight.behavior === "steer") {
      const steering = this.#queue.steering.filter((prompt) => prompt.requestId !== inflight.requestId)
      if (steering.length !== this.#queue.steering.length) {
        this.#queue.steering = steering
        this.#emitQueue()
      }
    }

    const previousLeafId = this.#target.leafId()
    this.#markOrigin(inflight.requestId, previousLeafId, 0)
    return { requestId: inflight.requestId }
  }

  /** The run settled: nothing is queued behind it any more. */
  handleSettled(): void {
    const changed = this.#queue.followUp.length > 0
    this.#queue.followUp = []
    this.#inflight = []
    if (changed) this.#emitQueue()
  }

  #prompt(command: CmdPrompt): void {
    const streaming = !this.#target.isIdle()
    const behavior = streaming ? (command.streamingBehavior ?? "steer") : undefined
    const inflight: InflightPrompt = {
      requestId: command.requestId,
      text: command.text,
      ...(behavior ? { behavior } : {}),
      disposition: streaming ? "queued" : "started",
      seen: false,
      paired: false,
    }
    this.#inflight.push(inflight)

    try {
      this.#target.sendUserMessage(promptContent(command), {
        expandPromptTemplates: true,
        ...(behavior ? { deliverAs: behavior } : {}),
      })
    } catch {
      this.#inflight = this.#inflight.filter((prompt) => prompt !== inflight)
      this.#send({ v: PROTOCOL_VERSION, type: "res.error", requestId: command.requestId, code: "prompt_failed" })
      return
    }

    if (behavior === "steer") this.#queue.steering.push({ requestId: command.requestId, text: command.text })
    if (behavior === "followUp") this.#queue.followUp.push({ requestId: command.requestId, text: command.text })
    if (behavior) this.#emitQueue()

    // pi handles this asynchronously; one macrotask is enough to know whether it
    // reached the message pipeline or was consumed as an extension command.
    this.#schedule(() => {
      if (inflight.seen) {
        this.#send({
          v: PROTOCOL_VERSION,
          type: "res.prompt",
          requestId: inflight.requestId,
          ok: true,
          disposition: inflight.disposition,
        })
        return
      }

      this.#inflight = this.#inflight.filter((prompt) => prompt !== inflight)
      this.#dropQueued(inflight.requestId)
      this.#send({
        v: PROTOCOL_VERSION,
        type: "res.prompt",
        requestId: inflight.requestId,
        ok: true,
        disposition: "handled",
      })
    })
  }

  #abort(command: CmdAbort): void {
    try {
      this.#target.abort()
      this.#send({ v: PROTOCOL_VERSION, type: "res.abort", requestId: command.requestId, ok: true })
    } catch {
      this.#send({ v: PROTOCOL_VERSION, type: "res.abort", requestId: command.requestId, ok: false })
    }
  }

  #markOrigin(requestId: string, previousLeafId: string | null, attempt: number): void {
    this.#schedule(() => {
      const entryId = this.#target.userEntryAfter(previousLeafId)
      if (!entryId) {
        if (attempt < MARKER_READ_ATTEMPTS) this.#markOrigin(requestId, previousLeafId, attempt + 1)
        return
      }

      const marker: OriginMarker = { requestId, origin: "web", entryId }
      this.#target.appendEntry(ORIGIN_MARKER_TYPE, marker)
    })
  }

  #dropQueued(requestId: string): void {
    const steering = this.#queue.steering.filter((prompt) => prompt.requestId !== requestId)
    const followUp = this.#queue.followUp.filter((prompt) => prompt.requestId !== requestId)
    const changed = steering.length !== this.#queue.steering.length || followUp.length !== this.#queue.followUp.length
    this.#queue = { steering, followUp }
    if (changed) this.#emitQueue()
  }

  #emitQueue(): void {
    this.#send({
      v: PROTOCOL_VERSION,
      type: "session.queue",
      ...projectQueue(
        this.#queue.steering.map((prompt) => prompt.text),
        this.#queue.followUp.map((prompt) => prompt.text),
      ),
    })
  }
}

function promptContent(command: CmdPrompt): PromptContent {
  if (!command.attachments || command.attachments.length === 0) return command.text
  return [{ type: "text", text: command.text }, ...command.attachments]
}

/** The prose of a user message: pi sends a string from a prompt and blocks when queued. */
function messageText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""

  return content
    .flatMap((part) =>
      typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text"
        ? [String((part as { text?: unknown }).text ?? "")]
        : [],
    )
    .join("")
}
