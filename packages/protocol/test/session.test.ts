import { describe, expect, test } from "bun:test"
import {
  RECORD_TEXT_CAP,
  capText,
  checkRead,
  checkWrite,
  recordSchema,
  sessionCompactionSchema,
  sessionMessageDeltaSchema,
  sessionMessageSchema,
  sessionQueueSchema,
  sessionRunSchema,
  sessionThinkingLevelSchema,
  sessionToolSchema,
} from "../src/index"

const record = {
  entryId: "entry-1",
  kind: "message" as const,
  role: "assistant" as const,
  at: 1_700_000_000_000,
  origin: "terminal" as const,
  blocks: [
    { type: "thinking" as const, thinking: "weighing the options", truncated: false },
    { type: "text" as const, text: "Done." },
    { type: "toolCall" as const, toolCallId: "call-1", name: "read", input: { path: "src/app.ts" } },
    {
      type: "toolResult" as const,
      toolCallId: "call-1",
      toolName: "read",
      text: "file body",
      isError: false,
      truncated: false,
    },
    { type: "image" as const, ref: "entry-1", mimeType: "image/png" },
    { type: "usage" as const, input: 10, output: 20 },
  ],
}

describe("the record projection", () => {
  test("every block shape the projection draws validates", () => {
    expect(checkWrite(recordSchema, record)).toBe(true)
  })

  test("a record without an entry id is valid: a live append is positional", () => {
    const { entryId: _entryId, ...positional } = record
    expect(checkWrite(recordSchema, positional)).toBe(true)
  })

  test("a block kind this version does not know is a write error, an extra field is not", () => {
    expect(
      checkWrite(recordSchema, { ...record, blocks: [{ type: "diagram", svg: "<svg/>" }] }),
    ).toBe(false)
    expect(
      checkRead(recordSchema, {
        ...record,
        blocks: [{ type: "text", text: "future", renderedBy: "v2" }],
      }),
    ).toBe(true)
  })

  test("the text cap is the one budget every capped block uses", () => {
    expect(RECORD_TEXT_CAP).toBe(2000)
    expect(capText("short")).toEqual({ text: "short", truncated: false })
    const long = capText("x".repeat(RECORD_TEXT_CAP + 5))
    expect(long.truncated).toBe(true)
    expect(long.text.length).toBe(RECORD_TEXT_CAP)
  })
})

describe("projected session frames", () => {
  test("a message delta carries its content index and one delta kind", () => {
    expect(
      checkWrite(sessionMessageDeltaSchema, {
        v: 1,
        type: "session.message_delta",
        seq: 3,
        instanceId: "instance-1",
        contentIndex: 0,
        text: "Hel",
      }),
    ).toBe(true)
    expect(
      checkWrite(sessionMessageDeltaSchema, {
        v: 1,
        type: "session.message_delta",
        seq: 4,
        instanceId: "instance-1",
        contentIndex: 1,
        thinking: "Hmm",
      }),
    ).toBe(true)
  })

  test("a message frame carries a capped record", () => {
    expect(
      checkWrite(sessionMessageSchema, {
        v: 1,
        type: "session.message",
        seq: 5,
        instanceId: "instance-1",
        record,
      }),
    ).toBe(true)
  })

  test("a tool frame covers start, update and end", () => {
    const base = { v: 1, type: "session.tool", instanceId: "instance-1" }
    expect(
      checkWrite(sessionToolSchema, {
        ...base,
        seq: 6,
        phase: "start",
        toolCallId: "call-1",
        name: "bash",
        args: { command: "bun test" },
      }),
    ).toBe(true)
    expect(
      checkWrite(sessionToolSchema, {
        ...base,
        seq: 7,
        phase: "update",
        toolCallId: "call-1",
        name: "bash",
        text: "running…",
      }),
    ).toBe(true)
    expect(
      checkWrite(sessionToolSchema, {
        ...base,
        seq: 8,
        phase: "end",
        toolCallId: "call-1",
        name: "bash",
        text: "14 passed",
        isError: false,
        durationMs: 312,
      }),
    ).toBe(true)
  })

  test("a run frame carries its phase and retry flag", () => {
    expect(
      checkWrite(sessionRunSchema, { v: 1, type: "session.run", seq: 9, instanceId: "instance-1", phase: "start" }),
    ).toBe(true)
    expect(
      checkWrite(sessionRunSchema, {
        v: 1,
        type: "session.run",
        seq: 10,
        instanceId: "instance-1",
        phase: "end",
        willRetry: true,
      }),
    ).toBe(true)
    expect(
      checkWrite(sessionRunSchema, {
        v: 1,
        type: "session.run",
        seq: 11,
        instanceId: "instance-1",
        phase: "settled",
        aborted: false,
      }),
    ).toBe(true)
  })

  test("a compaction frame covers start and both ends", () => {
    expect(
      checkWrite(sessionCompactionSchema, {
        v: 1,
        type: "session.compaction",
        seq: 12,
        instanceId: "instance-1",
        phase: "start",
        reason: "threshold",
      }),
    ).toBe(true)
    expect(
      checkWrite(sessionCompactionSchema, {
        v: 1,
        type: "session.compaction",
        seq: 13,
        instanceId: "instance-1",
        phase: "end",
        reason: "threshold",
        entryId: "entry-9",
        summary: "Earlier conversation summarised.",
        firstKeptEntryId: "entry-4",
      }),
    ).toBe(true)
    expect(
      checkWrite(sessionCompactionSchema, {
        v: 1,
        type: "session.compaction",
        seq: 14,
        instanceId: "instance-1",
        phase: "end",
        reason: "manual",
        aborted: true,
      }),
    ).toBe(true)
  })

  test("a queue frame carries the two lists pi keeps", () => {
    expect(
      checkWrite(sessionQueueSchema, {
        v: 1,
        type: "session.queue",
        seq: 15,
        instanceId: "instance-1",
        steering: ["correct course"],
        followUp: ["then run the tests", "and commit"],
      }),
    ).toBe(true)
  })

  test("a thinking-level frame carries the level", () => {
    expect(
      checkWrite(sessionThinkingLevelSchema, {
        v: 1,
        type: "session.thinking_level",
        seq: 16,
        instanceId: "instance-1",
        level: "high",
      }),
    ).toBe(true)
  })

  test("session frames are strict about unknown fields", () => {
    expect(
      checkWrite(sessionThinkingLevelSchema, {
        v: 1,
        type: "session.thinking_level",
        seq: 17,
        instanceId: "instance-1",
        level: "high",
        partial: { raw: true },
      }),
    ).toBe(false)
  })
})
