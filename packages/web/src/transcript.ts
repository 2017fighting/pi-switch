import type {
  HistoryBlobFrame,
  HistoryBlobPart,
  HistoryErrorCode,
  HistoryPageErrorFrame,
  HistoryPageFrame,
  InstanceSnapshot,
  SessionFrame,
  TranscriptRecord,
} from "@piswitch/protocol"

/** The live transcript is a window, not a store: #16 pages real history in behind it. */
export const MAX_TRANSCRIPT_ITEMS = 200

export interface StreamingTurn {
  text: string
  thinking: string
}

export type TranscriptItem =
  | { id: string; kind: "message"; record: TranscriptRecord }
  | {
      id: string
      kind: "tool"
      toolCallId: string
      name: string
      args?: unknown
      status: "running" | "ok" | "error"
      output: string
      durationMs?: number
    }
  | {
      id: string
      kind: "compaction"
      phase: "start" | "end"
      reason: string
      aborted: boolean
      willRetry: boolean
      errorMessage?: string
    }

export interface TranscriptQueue {
  steering: string[]
  followUp: string[]
}

export interface TranscriptState {
  items: TranscriptItem[]
  /** The assistant turn being streamed right now, before its record arrives. */
  streaming?: StreamingTurn
  run: "idle" | "running"
  thinkingLevel?: string
  /** What the extension queued into the active run, live from `session.queue`. */
  queue: TranscriptQueue
  /** Where the session stands as the server last told us. */
  history?: HistoryState
  /** Bodies fetched on demand, keyed `${entryId}:${part}`. */
  bodies?: Record<string, FetchedBody>
}

/**
 * What the browser knows about the whole conversation: whether the records it
 * holds reach the beginning, and where the next page starts. `notice` is set
 * when continuity cannot be proven.
 */
export interface HistoryState {
  sessionId: string | null
  leafId: string | null
  entryCount: number
  complete: boolean
  oldestEntryId?: string
  hasOlder: boolean
  loading: boolean
  notice?: string
}

/** One uncapped body the browser fetched by entry id. */
export type FetchedBody =
  | { state: "loading" }
  | { state: "ready"; text: string }
  | { state: "image"; data: string; mimeType: string }
  | { state: "missing" }

export function bodyKey(entryId: string, part: HistoryBlobPart): string {
  return `${entryId}:${part}`
}

export const emptyTranscript: TranscriptState = { items: [], run: "idle", queue: { steering: [], followUp: [] } }

function append(state: TranscriptState, item: TranscriptItem): TranscriptState {
  const items = [...state.items, item]
  return {
    ...state,
    items: items.length > MAX_TRANSCRIPT_ITEMS ? items.slice(items.length - MAX_TRANSCRIPT_ITEMS) : items,
  }
}

function replaceTool(
  state: TranscriptState,
  toolCallId: string,
  update: (item: Extract<TranscriptItem, { kind: "tool" }>) => TranscriptItem | undefined,
): TranscriptState | undefined {
  for (let index = state.items.length - 1; index >= 0; index -= 1) {
    const item = state.items[index]
    if (item.kind !== "tool" || item.toolCallId !== toolCallId) continue
    const next = update(item)
    if (!next) return undefined
    const items = [...state.items]
    items[index] = next
    return { ...state, items }
  }
  return undefined
}

function applyToolFrame(state: TranscriptState, frame: Extract<SessionFrame, { type: "session.tool" }>): TranscriptState {
  if (frame.phase === "start") {
    return append(state, {
      id: String(frame.seq),
      kind: "tool",
      toolCallId: frame.toolCallId,
      name: frame.name,
      args: frame.args,
      status: "running",
      output: "",
    })
  }

  const updated = replaceTool(state, frame.toolCallId, (item) => ({
    ...item,
    status: frame.phase === "end" ? (frame.isError ? "error" : "ok") : item.status,
    output: frame.text ?? item.output,
    ...(typeof frame.durationMs === "number" ? { durationMs: frame.durationMs } : {}),
  }))

  // An update for a call we never saw start still becomes a card: the output matters more than the header.
  if (updated) return updated
  return append(state, {
    id: String(frame.seq),
    kind: "tool",
    toolCallId: frame.toolCallId,
    name: frame.name,
    status: frame.phase === "end" ? (frame.isError ? "error" : "ok") : "running",
    output: frame.text ?? "",
    ...(typeof frame.durationMs === "number" ? { durationMs: frame.durationMs } : {}),
  })
}

function applyMessageFrame(
  state: TranscriptState,
  frame: Extract<SessionFrame, { type: "session.message" }>,
): TranscriptState {
  const record = frame.record

  if (record.role === "toolResult") {
    const result = record.blocks.find((block) => block.type === "toolResult")
    if (result?.type === "toolResult") {
      const merged = replaceTool(state, result.toolCallId, (item) => ({
        ...item,
        status: result.isError ? "error" : "ok",
        output: item.output.length > 0 ? item.output : result.text,
      }))
      if (merged) return merged
    }
  }

  const next = append(state, { id: String(frame.seq), kind: "message", record })
  return record.role === "assistant" ? { ...next, streaming: undefined } : next
}

function applyCompactionFrame(
  state: TranscriptState,
  frame: Extract<SessionFrame, { type: "session.compaction" }>,
): TranscriptState {
  if (frame.phase === "start") {
    return append(state, {
      id: String(frame.seq),
      kind: "compaction",
      phase: "start",
      reason: frame.reason,
      aborted: false,
      willRetry: false,
    })
  }

  const notice: TranscriptItem = {
    id: String(frame.seq),
    kind: "compaction",
    phase: "end",
    reason: frame.reason,
    aborted: frame.aborted === true,
    willRetry: frame.willRetry === true,
    errorMessage: frame.errorMessage,
  }

  for (let index = state.items.length - 1; index >= 0; index -= 1) {
    const item = state.items[index]
    if (item.kind !== "compaction" || item.phase !== "start") continue
    const items = [...state.items]
    items[index] = notice
    return { ...state, items }
  }
  return append(state, notice)
}

/** Apply one projected session frame. Frames the transcript does not draw leave it untouched. */
export function applySessionFrame(state: TranscriptState, frame: SessionFrame): TranscriptState {
  switch (frame.type) {
    case "session.message_delta": {
      const streaming = state.streaming ?? { text: "", thinking: "" }
      return {
        ...state,
        streaming: {
          text: streaming.text + (frame.text ?? ""),
          thinking: streaming.thinking + (frame.thinking ?? ""),
        },
      }
    }

    case "session.message":
      return applyMessageFrame(state, frame)

    case "session.tool":
      return applyToolFrame(state, frame)

    case "session.compaction":
      return applyCompactionFrame(state, frame)

    case "session.run":
      return { ...state, run: frame.phase === "settled" ? "idle" : "running" }

    case "session.thinking_level":
      return { ...state, thinkingLevel: frame.level }

    case "session.queue":
      return { ...state, queue: { steering: [...frame.steering], followUp: [...frame.followUp] } }

    case "session.head":
      return {
        ...state,
        history: {
          ...(state.history ?? emptyHistory),
          sessionId: frame.sessionId,
          leafId: frame.leafId,
          entryCount: frame.entryCount,
        },
      }

    case "session.entry_id":
      return attachEntryId(state, frame.entryId)

    default:
      return state
  }
}

const emptyHistory: HistoryState = {
  sessionId: null,
  leafId: null,
  entryCount: 0,
  complete: false,
  hasOlder: false,
  loading: false,
}

/** Records and pages are keyed by the entry id, so a re-page cannot double it. */
function itemId(record: TranscriptRecord, fallback: string): string {
  return record.entryId ?? fallback
}

function recordItem(record: TranscriptRecord, fallback: string): TranscriptItem {
  return { id: itemId(record, fallback), kind: "message", record }
}

/**
 * A live append is sent positionally and its entry id follows one macrotask
 * later, so only the newest message can take it: when parallel tool calls or a
 * tree move got there first the id belongs to a record we were not sent, and
 * `history.page` resolves the position instead.
 */
function attachEntryId(state: TranscriptState, entryId: string): TranscriptState {
  const newest = state.items.length - 1
  const item = state.items[newest]
  if (!item || item.kind !== "message" || item.record.entryId) return state

  const items = [...state.items]
  items[newest] = { ...item, id: entryId, record: { ...item.record, entryId } }
  return { ...state, items }
}

/**
 * First paint: the server's ring replaces the transcript wholesale. A snapshot
 * that does not reach the beginning says so instead of passing a tail off as
 * the whole conversation.
 */
export function applySnapshot(state: TranscriptState, snapshot: InstanceSnapshot): TranscriptState {
  const items = snapshot.records.map((record, index) => recordItem(record, `snapshot-${index}`))
  const oldestEntryId = snapshot.oldestEntryId ?? snapshot.records[0]?.entryId

  return {
    ...state,
    items,
    streaming: undefined,
    history: {
      sessionId: snapshot.sessionId,
      leafId: snapshot.leafId,
      entryCount: snapshot.entryCount,
      complete: snapshot.complete,
      ...(oldestEntryId ? { oldestEntryId } : {}),
      // The ring reaching the beginning and the session holding nothing older
      // are different facts; a complete ring is the only one that proves it.
      hasOlder: !snapshot.complete,
      loading: false,
    },
  }
}

/**
 * One page of history: older records prepend, newer ones append. Records whose
 * entry id is already drawn are dropped, so a repeated page cannot duplicate a
 * message.
 */
export function applyHistoryPage(
  state: TranscriptState,
  page: HistoryPageFrame,
  direction: "older" | "newer",
): TranscriptState {
  const history = state.history ?? emptyHistory
  const known = new Set(state.items.map((item) => item.id))
  const fresh = page.records.filter((record) => !record.entryId || !known.has(record.entryId))
  const added = fresh.map((record, index) => recordItem(record, `${direction}-${index}`))
  const records = direction === "older" ? [...added, ...state.items] : [...state.items, ...added]
  const firstAdded = added[0]
  const addedOldest = firstAdded?.kind === "message" ? firstAdded.record.entryId : undefined
  const oldestEntryId = direction === "older" ? (addedOldest ?? history.oldestEntryId) : history.oldestEntryId

  return {
    ...state,
    items: records,
    history: {
      ...history,
      leafId: page.leafId,
      entryCount: page.entryCount,
      ...(oldestEntryId ? { oldestEntryId } : {}),
      hasOlder: page.hasOlder,
      complete: direction === "older" ? !page.hasOlder : history.complete,
      loading: false,
    },
  }
}

/** A page or a body the machine would not give us is said out loud, not swallowed. */
export function applyHistoryError(
  state: TranscriptState,
  frame: HistoryPageErrorFrame,
  direction: "older" | "newer",
): TranscriptState {
  const history = state.history ?? emptyHistory
  const notice = errorNotice(frame.code, direction)
  return {
    ...state,
    history: { ...history, loading: false, notice },
  }
}

function errorNotice(code: HistoryErrorCode, direction: "older" | "newer"): string {
  if (code === "unknown_cursor") {
    return direction === "older"
      ? "Earlier messages could not be loaded: the session has moved on since this page started."
      : "Newer messages could not be loaded: the session has moved on since this page started."
  }
  if (code === "instance_not_found") return "The terminal is no longer attached, so history cannot be fetched."
  return "That part of the conversation is no longer stored on the terminal."
}

/** Mark a body as being fetched, so the affordance can say so while it travels. */
export function requestBody(state: TranscriptState, entryId: string, part: HistoryBlobPart): TranscriptState {
  return {
    ...state,
    bodies: { ...(state.bodies ?? {}), [bodyKey(entryId, part)]: { state: "loading" } },
  }
}

/** A body the machine sent: the full thinking, the full tool output, the image bytes. */
export function applyBlob(state: TranscriptState, frame: HistoryBlobFrame): TranscriptState {
  const key = bodyKey(frame.entryId, frame.part)
  const body: FetchedBody =
    frame.data && frame.mimeType
      ? { state: "image", data: frame.data, mimeType: frame.mimeType }
      : { state: "ready", text: frame.text ?? "" }
  return { ...state, bodies: { ...(state.bodies ?? {}), [key]: body } }
}

export function applyBlobError(
  state: TranscriptState,
  entryId: string,
  part: HistoryBlobPart,
): TranscriptState {
  const key = bodyKey(entryId, part)
  return { ...state, bodies: { ...(state.bodies ?? {}), [key]: { state: "missing" } } }
}

/**
 * The transcript cannot be extended at all — there is no id to page from. Say
 * it where the reader can see it instead of leaving an affordance that does
 * nothing.
 */
export function markHistoryUnprovable(state: TranscriptState, notice: string): TranscriptState {
  return {
    ...state,
    history: { ...(state.history ?? emptyHistory), loading: false, notice },
  }
}

/** The argument that names what a tool call did, for the collapsed summary line. */
export function toolSummary(args: unknown): string {
  if (typeof args !== "object" || args === null) return ""
  const input = args as Record<string, unknown>
  for (const key of ["command", "path", "pattern", "url", "query"]) {
    const value = input[key]
    if (typeof value === "string" && value.length > 0) return value
  }
  return ""
}
