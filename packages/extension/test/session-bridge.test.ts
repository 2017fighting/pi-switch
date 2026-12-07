import { describe, expect, test } from "bun:test"
import { RECORD_TEXT_CAP, type SessionEvent } from "@piswitch/protocol"
import { SessionBridge, type ProjectablePiEvent } from "../src/session-bridge"

function scripted(events: ProjectablePiEvent[]): SessionEvent[] {
  const frames: SessionEvent[] = []
  const bridge = new SessionBridge({ send: (frame) => frames.push(frame) })
  for (const event of events) bridge.handle(event)
  return frames
}

describe("the session bridge", () => {
  test("a run projects as a delta stream, a message, tool activity and the run lifecycle", () => {
    const frames = scripted([
      { type: "agent_start" },
      { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Hmm" } },
      { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Reading" } },
      { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: " it." } },
      {
        type: "message_end",
        message: {
          role: "assistant",
          timestamp: 1_700_000_000_000,
          content: [
            { type: "thinking", thinking: "Hmm" },
            { type: "text", text: "Reading it." },
            { type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.ts" } },
          ],
        },
      },
      { type: "tool_execution_start", toolCallId: "call-1", toolName: "read", args: { path: "a.ts" } },
      {
        type: "tool_execution_update",
        toolCallId: "call-1",
        toolName: "read",
        partialResult: { content: [{ type: "text", text: "line 1" }] },
      },
      {
        type: "tool_execution_end",
        toolCallId: "call-1",
        toolName: "read",
        result: { content: [{ type: "text", text: "line 1\nline 2" }] },
        isError: false,
        durationMs: 18,
      },
      { type: "agent_end" },
      { type: "agent_settled", aborted: false },
    ])

    expect(frames).toEqual([
      { v: 1, type: "session.run", phase: "start" },
      { v: 1, type: "session.message_delta", contentIndex: 0, thinking: "Hmm" },
      { v: 1, type: "session.message_delta", contentIndex: 1, text: "Reading" },
      { v: 1, type: "session.message_delta", contentIndex: 1, text: " it." },
      {
        v: 1,
        type: "session.message",
        record: {
          kind: "message",
          role: "assistant",
          at: 1_700_000_000_000,
          blocks: [
            { type: "thinking", thinking: "Hmm", truncated: false },
            { type: "text", text: "Reading it." },
            { type: "toolCall", toolCallId: "call-1", name: "read", input: { path: "a.ts" } },
          ],
        },
      },
      { v: 1, type: "session.tool", phase: "start", toolCallId: "call-1", name: "read", args: { path: "a.ts" } },
      { v: 1, type: "session.tool", phase: "update", toolCallId: "call-1", name: "read", text: "line 1" },
      {
        v: 1,
        type: "session.tool",
        phase: "end",
        toolCallId: "call-1",
        name: "read",
        text: "line 1\nline 2",
        isError: false,
        durationMs: 18,
      },
      { v: 1, type: "session.run", phase: "end" },
      { v: 1, type: "session.run", phase: "settled", aborted: false },
    ])
  })

  test("no raw pi payload crosses: only the projected fields are on the wire", () => {
    // The real events carry far more than the projection reads; a variable keeps
    // them past the excess-property check so this is a real "did it leak" test.
    const rawDelta = { type: "text_delta", contentIndex: 0, delta: "ok", partial: { secret: true } }
    const rawMessage = {
      role: "assistant",
      timestamp: 1_700_000_000_000,
      content: [{ type: "text", text: "ok" }],
      api: "anthropic-messages",
      provider: "anthropic",
      model: "claude",
      diagnostics: [{ message: "internal" }],
    }

    const frames = scripted([
      { type: "message_update", assistantMessageEvent: rawDelta },
      { type: "message_end", message: rawMessage },
    ])

    expect(frames.map((frame) => frame.type)).toEqual(["session.message_delta", "session.message"])
    const wire = JSON.stringify(frames)
    for (const raw of ["partial", "assistantMessageEvent", "diagnostics", "anthropic-messages", "secret"]) {
      expect(wire).not.toContain(raw)
    }
  })

  test("a delta the projection does not draw sends nothing", () => {
    const frames = scripted([
      { type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 2, delta: '{"pa' } },
      { type: "message_update", assistantMessageEvent: { type: "done", contentIndex: 0 } },
    ])
    expect(frames).toEqual([])
  })

  test("a compaction projects a start and a capped end", () => {
    const summary = "s".repeat(RECORD_TEXT_CAP + 1)
    const frames = scripted([
      { type: "compaction_start", reason: "threshold", willRetry: false },
      {
        type: "compaction_end",
        reason: "threshold",
        entryId: "entry-9",
        summary,
        firstKeptEntryId: "entry-4",
      },
      { type: "compaction_failed", reason: "manual", aborted: true },
    ])

    expect(frames).toHaveLength(3)
    expect(frames[0]).toEqual({ v: 1, type: "session.compaction", phase: "start", reason: "threshold", willRetry: false })
    expect(frames[1]).toMatchObject({
      v: 1,
      type: "session.compaction",
      phase: "end",
      reason: "threshold",
      entryId: "entry-9",
      firstKeptEntryId: "entry-4",
    })
    const end = frames[1] as { summary?: string }
    expect(end.summary?.length).toBe(RECORD_TEXT_CAP)
    expect(frames[2]).toEqual({ v: 1, type: "session.compaction", phase: "end", reason: "manual", aborted: true })
  })

  test("a thinking-level change projects the level", () => {
    expect(scripted([{ type: "thinking_level_select", level: "high" }])).toEqual([
      { v: 1, type: "session.thinking_level", level: "high" },
    ])
  })
})

describe("origin on a projected message", () => {
  test("a web-sent user message reaches the browser marked as web", () => {
    const frames = scripted([
      {
        type: "message_end",
        message: { role: "user", content: "from the browser", timestamp: 1 },
        origin: "web",
      },
    ])
    expect(frames).toEqual([
      {
        v: 1,
        type: "session.message",
        record: {
          kind: "message",
          role: "user",
          at: 1,
          origin: "web",
          blocks: [{ type: "text", text: "from the browser" }],
        },
      },
    ])
  })
})
