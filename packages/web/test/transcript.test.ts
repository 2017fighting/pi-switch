import { describe, expect, test } from "bun:test"
import type { SessionFrame, TranscriptRecord } from "@piswitch/protocol"
import {
  MAX_TRANSCRIPT_ITEMS,
  applySessionFrame,
  emptyTranscript,
  toolSummary,
  type TranscriptState,
} from "../src/transcript"

function feed(frames: SessionFrame[], from: TranscriptState = emptyTranscript): TranscriptState {
  return frames.reduce(applySessionFrame, from)
}

const assistantRecord: TranscriptRecord = {
  kind: "message",
  role: "assistant",
  at: 1,
  blocks: [{ type: "text", text: "Reading it." }],
}

describe("the live transcript", () => {
  test("streamed text accumulates and is replaced by the completed record", () => {
    const streaming = feed([
      { v: 1, type: "session.message_delta", seq: 1, instanceId: "i", contentIndex: 1, text: "Reading" },
      { v: 1, type: "session.message_delta", seq: 2, instanceId: "i", contentIndex: 1, text: " it." },
    ])
    expect(streaming.streaming).toEqual({ text: "Reading it.", thinking: "" })
    expect(streaming.items).toEqual([])

    const settled = applySessionFrame(streaming, {
      v: 1,
      type: "session.message",
      seq: 3,
      instanceId: "i",
      record: assistantRecord,
    })
    expect(settled.streaming).toBeUndefined()
    expect(settled.items).toEqual([{ id: "3", kind: "message", record: assistantRecord }])
  })

  test("thinking streams beside the text", () => {
    const state = feed([
      { v: 1, type: "session.message_delta", seq: 1, instanceId: "i", contentIndex: 0, thinking: "Hmm" },
      { v: 1, type: "session.message_delta", seq: 2, instanceId: "i", contentIndex: 1, text: "Ok" },
    ])
    expect(state.streaming).toEqual({ thinking: "Hmm", text: "Ok" })
  })

  test("a user message from the terminal appears as a record", () => {
    const record: TranscriptRecord = { kind: "message", role: "user", at: 1, blocks: [{ type: "text", text: "hi" }] }
    const state = applySessionFrame(emptyTranscript, {
      v: 1,
      type: "session.message",
      seq: 1,
      instanceId: "i",
      record,
    })
    expect(state.items).toHaveLength(1)
    expect(state.items[0]).toEqual({ id: "1", kind: "message", record })
  })

  test("a tool call starts running, streams its output and ends with its status", () => {
    const state = feed([
      {
        v: 1,
        type: "session.tool",
        seq: 1,
        instanceId: "i",
        phase: "start",
        toolCallId: "call-1",
        name: "bash",
        args: { command: "bun test" },
      },
      { v: 1, type: "session.tool", seq: 2, instanceId: "i", phase: "update", toolCallId: "call-1", name: "bash", text: "running" },
      {
        v: 1,
        type: "session.tool",
        seq: 3,
        instanceId: "i",
        phase: "end",
        toolCallId: "call-1",
        name: "bash",
        text: "14 passed",
        isError: false,
        durationMs: 312,
      },
    ])

    expect(state.items).toEqual([
      {
        id: "1",
        kind: "tool",
        toolCallId: "call-1",
        name: "bash",
        args: { command: "bun test" },
        status: "ok",
        output: "14 passed",
        durationMs: 312,
      },
    ])
  })

  test("a failed tool keeps its error status", () => {
    const state = feed([
      { v: 1, type: "session.tool", seq: 1, instanceId: "i", phase: "start", toolCallId: "c", name: "bash" },
      {
        v: 1,
        type: "session.tool",
        seq: 2,
        instanceId: "i",
        phase: "end",
        toolCallId: "c",
        name: "bash",
        text: "exit code 1",
        isError: true,
      },
    ])
    expect(state.items[0]).toMatchObject({ kind: "tool", status: "error", output: "exit code 1" })
  })

  test("a tool-result record fills its tool card rather than doubling it", () => {
    const state = feed([
      { v: 1, type: "session.tool", seq: 1, instanceId: "i", phase: "start", toolCallId: "call-1", name: "read" },
      {
        v: 1,
        type: "session.message",
        seq: 2,
        instanceId: "i",
        record: {
          kind: "message",
          role: "toolResult",
          toolName: "read",
          at: 1,
          blocks: [
            { type: "toolResult", toolCallId: "call-1", toolName: "read", text: "line 1", isError: false, truncated: false },
          ],
        },
      },
    ])

    expect(state.items).toHaveLength(1)
    expect(state.items[0]).toMatchObject({ kind: "tool", status: "ok", output: "line 1" })
  })

  test("a tool result with no card of its own is still shown", () => {
    const state = applySessionFrame(emptyTranscript, {
      v: 1,
      type: "session.message",
      seq: 1,
      instanceId: "i",
      record: {
        kind: "message",
        role: "toolResult",
        at: 1,
        blocks: [{ type: "toolResult", toolCallId: "gone", toolName: "read", text: "x", isError: false, truncated: false }],
      },
    })
    expect(state.items[0]).toMatchObject({ kind: "message" })
  })

  test("a compaction notice opens and then reports how it ended", () => {
    const state = feed([
      { v: 1, type: "session.compaction", seq: 1, instanceId: "i", phase: "start", reason: "threshold" },
      {
        v: 1,
        type: "session.compaction",
        seq: 2,
        instanceId: "i",
        phase: "end",
        reason: "threshold",
        entryId: "entry-9",
        summary: "Earlier turns summarised.",
      },
    ])

    expect(state.items).toEqual([
      {
        id: "2",
        kind: "compaction",
        phase: "end",
        reason: "threshold",
        aborted: false,
        willRetry: false,
        errorMessage: undefined,
      },
    ])
  })

  test("a cancelled compaction says so", () => {
    const state = feed([
      { v: 1, type: "session.compaction", seq: 1, instanceId: "i", phase: "start", reason: "manual" },
      { v: 1, type: "session.compaction", seq: 2, instanceId: "i", phase: "end", reason: "manual", aborted: true },
    ])
    expect(state.items[0]).toMatchObject({ kind: "compaction", aborted: true })
  })

  test("the run is busy until pi settles, not when the low-level run ends", () => {
    const running = applySessionFrame(emptyTranscript, {
      v: 1,
      type: "session.run",
      seq: 1,
      instanceId: "i",
      phase: "start",
    })
    expect(running.run).toBe("running")

    const ended = applySessionFrame(running, { v: 1, type: "session.run", seq: 2, instanceId: "i", phase: "end" })
    expect(ended.run).toBe("running")

    const settled = applySessionFrame(ended, {
      v: 1,
      type: "session.run",
      seq: 3,
      instanceId: "i",
      phase: "settled",
      aborted: false,
    })
    expect(settled.run).toBe("idle")
  })

  test("the thinking level is remembered but not drawn as a record", () => {
    const state = applySessionFrame(emptyTranscript, {
      v: 1,
      type: "session.thinking_level",
      seq: 1,
      instanceId: "i",
      level: "high",
    })
    expect(state.thinkingLevel).toBe("high")
    expect(state.items).toEqual([])
  })

  test("an unknown frame leaves the transcript untouched", () => {
    const state = feed([{ v: 1, type: "session.message_delta", seq: 1, instanceId: "i", contentIndex: 0, text: "a" }])
    expect(applySessionFrame(state, { v: 1, type: "future.session_frame" } as unknown as SessionFrame)).toBe(state)
  })

  test("the live transcript is bounded: the oldest records fall off first", () => {
    const frames: SessionFrame[] = Array.from({ length: MAX_TRANSCRIPT_ITEMS + 5 }, (_value, index) => ({
      v: 1,
      type: "session.message" as const,
      seq: index,
      instanceId: "i",
      record: { kind: "message" as const, role: "user" as const, at: index, blocks: [{ type: "text" as const, text: `m${index}` }] },
    }))
    const state = feed(frames)
    expect(state.items).toHaveLength(MAX_TRANSCRIPT_ITEMS)
    expect(state.items[0].id).toBe(String(frames.length - MAX_TRANSCRIPT_ITEMS))
  })
})

describe("tool summaries", () => {
  test("a call is summarised by the argument that names what it did", () => {
    expect(toolSummary({ command: "bun test" })).toBe("bun test")
    expect(toolSummary({ path: "src/app.ts" })).toBe("src/app.ts")
    expect(toolSummary({ pattern: "TODO" })).toBe("TODO")
    expect(toolSummary(undefined)).toBe("")
    expect(toolSummary({})).toBe("")
  })
})

describe("the live queue", () => {
  test("session.queue replaces both lists", () => {
    const state = feed([
      { v: 1, type: "session.queue", seq: 1, instanceId: "i", steering: ["left a bit"], followUp: ["then this"] },
      { v: 1, type: "session.queue", seq: 2, instanceId: "i", steering: [], followUp: ["then this"] },
    ])
    expect(state.queue).toEqual({ steering: [], followUp: ["then this"] })
  })
})
