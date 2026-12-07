import type { SessionFrame, TranscriptRecord } from "@piswitch/protocol"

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

    default:
      return state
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
