import { ORIGIN_MARKER_TYPE, capText, type RecordBlock, type RecordOrigin, type TranscriptRecord } from "@piswitch/protocol"

/**
 * The projection from pi's own events to the one renderable record shape. Pure
 * and pi-typed structurally, so it can be driven from a scripted stream in
 * tests without a pi process.
 *
 * Caps: thinking, tool output and compaction summaries are cut to
 * `RECORD_TEXT_CAP` and marked `truncated`; the full bodies are fetched by
 * `entryId` in #16, so nothing is lost, only deferred.
 */

export type CompactionReason = "manual" | "threshold" | "overflow"

/** The assistant stream events that carry prose. The rest carry no delta. */
export interface DeltaEvent {
  type: string
  contentIndex?: number
  delta?: string
}

export type MessageBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "toolCall"; id: string; name: string; arguments: unknown }
  | { type: "image"; data: string; mimeType: string }

export interface UsageLike {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
}

/** The message shape pi hands to `message_end`; a subset of its agent messages. */
export interface MessageLike {
  role: string
  content?: string | readonly MessageBlock[]
  timestamp?: number
  toolCallId?: string
  toolName?: string
  isError?: boolean
  errorMessage?: string
  /** `error` and `aborted` turns are drawn as errors, not as ordinary prose. */
  stopReason?: string
  usage?: UsageLike
}

export interface ToolEvent {
  type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end"
  toolCallId: string
  toolName: string
  args?: unknown
  partialResult?: unknown
  result?: unknown
  isError?: boolean
  durationMs?: number
}

export type CompactionEvent =
  | { phase: "start"; reason: CompactionReason; willRetry?: boolean }
  | {
      phase: "end"
      reason: CompactionReason
      willRetry?: boolean
      aborted?: boolean
      entryId?: string
      summary?: string
      firstKeptEntryId?: string
      errorMessage?: string
    }

export interface DeltaProjection {
  contentIndex: number
  text?: string
  thinking?: string
}

export interface ToolProjection {
  phase: "start" | "update" | "end"
  toolCallId: string
  name: string
  args?: unknown
  text?: string
  isError?: boolean
  durationMs?: number
}

export interface CompactionProjection {
  phase: "start" | "end"
  reason: CompactionReason
  willRetry?: boolean
  aborted?: boolean
  entryId?: string
  summary?: string
  firstKeptEntryId?: string
  errorMessage?: string
}

export interface QueueProjection {
  steering: string[]
  followUp: string[]
}

export interface ProjectMessageOptions {
  /** Known synchronously for entries pi writes itself; see #16 for the live deferral. */
  entryId?: string
  /** Which window asked for the message; absent leaves the marker for #16 to read. */
  origin?: RecordOrigin
}

/** A streamed delta becomes one frame; everything else in the stream is silent. */
export function projectDelta(event: DeltaEvent): DeltaProjection | undefined {
  if (typeof event.contentIndex !== "number" || typeof event.delta !== "string") return undefined
  if (event.type === "text_delta") return { contentIndex: event.contentIndex, text: event.delta }
  if (event.type === "thinking_delta") return { contentIndex: event.contentIndex, thinking: event.delta }
  return undefined
}

/**
 * Tool results are `{ content: TextContent[] }` for pi's own tools and a bare
 * string for custom ones; anything else carries no readable body.
 */
export function toolResultText(value: unknown): string {
  if (typeof value === "string") return value
  if (typeof value !== "object" || value === null) return ""

  const content = (value as { content?: unknown }).content
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""

  return content
    .flatMap((part) =>
      typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text"
        ? [(part as { text?: unknown }).text ?? ""]
        : [],
    )
    .filter((text): text is string => typeof text === "string")
    .join("\n")
}

function textBlocks(content: string | readonly MessageBlock[] | undefined): RecordBlock[] {
  if (typeof content === "string") return content.length > 0 ? [{ type: "text", text: content }] : []
  if (!content) return []

  const blocks: RecordBlock[] = []
  for (const block of content) {
    if (block.type === "text") blocks.push({ type: "text", text: block.text })
    else if (block.type === "image") blocks.push({ type: "image", ref: "", mimeType: block.mimeType })
  }
  return blocks
}

function assistantBlocks(message: MessageLike): RecordBlock[] {
  const blocks: RecordBlock[] = []
  const content = Array.isArray(message.content) ? message.content : []

  for (const block of content) {
    if (block.type === "text") blocks.push({ type: "text", text: block.text })
    else if (block.type === "thinking") {
      const capped = capText(block.thinking)
      blocks.push({ type: "thinking", thinking: capped.text, truncated: capped.truncated })
    } else if (block.type === "toolCall") {
      blocks.push({ type: "toolCall", toolCallId: block.id, name: block.name, input: block.arguments })
    }
  }

  if (typeof message.errorMessage === "string" && message.errorMessage.length > 0) {
    blocks.push({ type: "text", text: message.errorMessage })
  }

  const usage = message.usage
  if (usage && typeof usage.input === "number" && typeof usage.output === "number") {
    blocks.push({
      type: "usage",
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite,
    })
  }

  return blocks
}

function toolResultBlock(message: MessageLike): RecordBlock {
  const capped = capText(toolResultText({ content: message.content }))
  return {
    type: "toolResult",
    toolCallId: message.toolCallId ?? "",
    toolName: message.toolName ?? "",
    text: capped.text,
    isError: message.isError === true,
    truncated: capped.truncated,
  }
}

/**
 * One pi message becomes one record. System messages are pi's prompt plumbing
 * and never reach the transcript; the compaction and branch summary roles are
 * projected by `projectCompaction` instead.
 */
export function projectMessage(
  message: MessageLike,
  at = Date.now(),
  options: ProjectMessageOptions = {},
): TranscriptRecord | undefined {
  const base = { at: message.timestamp ?? at, ...(options.entryId ? { entryId: options.entryId } : {}) }

  if (message.role === "user") {
    const blocks = textBlocks(message.content)
    if (blocks.length === 0) return undefined
    return {
      ...base,
      kind: "message",
      role: "user",
      ...(options.origin ? { origin: options.origin } : {}),
      blocks: namedImages(blocks, options.entryId),
    }
  }

  if (message.role === "assistant") {
    const record: TranscriptRecord = { ...base, kind: "message", role: "assistant", blocks: assistantBlocks(message) }
    if (message.stopReason === "error" || message.stopReason === "aborted") {
      return { ...record, meta: { stopReason: message.stopReason } }
    }
    return record
  }

  if (message.role === "toolResult") {
    return {
      ...base,
      kind: "message",
      role: "toolResult",
      toolName: message.toolName,
      blocks: [toolResultBlock(message)],
    }
  }

  if (message.role === "custom") {
    const blocks = textBlocks(message.content)
    if (blocks.length === 0) return undefined
    return { ...base, kind: "custom", role: "custom", blocks: namedImages(blocks, options.entryId) }
  }

  return undefined
}

/**
 * One pi session entry, as pi's `SessionManager` reads it back out of the tree.
 * Structural, not imported: the projection stays drivable from a scripted
 * session in tests, the same way the stream projection is.
 */
export interface SessionEntryLike {
  type: string
  id: string
  parentId: string | null
  timestamp?: string
  message?: MessageLike
  content?: string | readonly MessageBlock[]
  summary?: string
  firstKeptEntryId?: string
  tokensBefore?: number
  /** pi's own `custom` entries carry a kind and a body; the origin marker is one. */
  customType?: string
  data?: unknown
}

/**
 * Which entries the web sent, read back out of the session file: the origin
 * markers on the branch, keyed by the entry each one names.
 *
 * The marker is written after the user entry exists, which is why it names it
 * and why a page projected later has to consult the whole branch: the marker
 * for a record can sit after the page window that holds the record.
 */
export function projectOrigins(branch: readonly SessionEntryLike[]): Map<string, RecordOrigin> {
  const origins = new Map<string, RecordOrigin>()

  for (const entry of branch) {
    if (entry.type !== "custom" || entry.customType !== ORIGIN_MARKER_TYPE) continue
    const marker = entry.data
    if (typeof marker !== "object" || marker === null) continue
    const { entryId, origin } = marker as { entryId?: unknown; origin?: unknown }
    if (typeof entryId !== "string" || origin !== "web") continue
    origins.set(entryId, origin)
  }

  return origins
}

/**
 * One session entry becomes one record, or nothing when the transcript does not
 * draw it: pi's system prompt, usage, labels, model and thinking-level changes,
 * context edits, branch summaries and extension state (including our own origin
 * marker) never appear in the transcript.
 *
 * Unlike a live append, a paged entry carries its id from the start, so the
 * browser can page from it and fetch the bodies the projection caps.
 *
 * `origins` is what `projectOrigins` read off the branch: a user entry the web
 * sent is drawn as sent from the web, not as one typed at the terminal.
 */
export function projectEntry(
  entry: SessionEntryLike,
  origins?: ReadonlyMap<string, RecordOrigin>,
): TranscriptRecord | undefined {
  const at = entry.timestamp ? Date.parse(entry.timestamp) : Date.now()
  const origin = origins?.get(entry.id)

  if (entry.type === "message") {
    return entry.message
      ? projectMessage(entry.message, at, { entryId: entry.id, ...(origin ? { origin } : {}) })
      : undefined
  }

  if (entry.type === "custom_message") {
    return projectMessage({ role: "custom", content: entry.content, timestamp: at }, at, {
      entryId: entry.id,
    })
  }

  if (entry.type === "compaction") {
    return {
      entryId: entry.id,
      kind: "compaction",
      at,
      blocks: [{ type: "text", text: capText(entry.summary ?? "").text }],
      meta: { firstKeptEntryId: entry.firstKeptEntryId, tokensBefore: entry.tokensBefore },
    }
  }

  return undefined
}

/** An image block names the body #16 fetches; without an entry id there is no ref yet. */
function namedImages(blocks: RecordBlock[], entryId: string | undefined): RecordBlock[] {
  if (!entryId) return blocks
  return blocks.map((block) => (block.type === "image" ? { ...block, ref: entryId } : block))
}

export function projectToolStart(event: ToolEvent): ToolProjection {
  return { phase: "start", toolCallId: event.toolCallId, name: event.toolName, args: event.args }
}

export function projectToolUpdate(event: ToolEvent): ToolProjection {
  const capped = capText(toolResultText(event.partialResult))
  return { phase: "update", toolCallId: event.toolCallId, name: event.toolName, text: capped.text }
}

export function projectToolEnd(event: ToolEvent): ToolProjection {
  const capped = capText(toolResultText(event.result))
  const projection: ToolProjection = {
    phase: "end",
    toolCallId: event.toolCallId,
    name: event.toolName,
    text: capped.text,
    isError: event.isError === true,
  }
  if (typeof event.durationMs === "number") projection.durationMs = Math.round(event.durationMs)
  return projection
}

export function projectCompaction(event: CompactionEvent): CompactionProjection {
  const projection: CompactionProjection = { phase: event.phase, reason: event.reason }
  if (typeof event.willRetry === "boolean") projection.willRetry = event.willRetry

  if (event.phase === "start") return projection

  if (event.aborted === true) projection.aborted = true
  if (event.entryId) projection.entryId = event.entryId
  if (event.firstKeptEntryId) projection.firstKeptEntryId = event.firstKeptEntryId
  if (event.summary !== undefined) projection.summary = capText(event.summary).text
  if (event.errorMessage !== undefined) projection.errorMessage = capText(event.errorMessage).text
  return projection
}

/**
 * The queue frame for #15, which owns the live source: pi's `queue_update` is a
 * session event no extension can subscribe to, so nothing emits this yet.
 */
export function projectQueue(steering: readonly string[], followUp: readonly string[]): QueueProjection {
  return { steering: [...steering], followUp: [...followUp] }
}
