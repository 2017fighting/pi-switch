import { describe, expect, test } from "bun:test"
import { RECORD_TEXT_CAP } from "@piswitch/protocol"
import {
  projectDelta,
  projectEntry,
  projectMessage,
  projectCompaction,
  projectOrigins,
  projectQueue,
  projectToolEnd,
  projectToolStart,
  projectToolUpdate,
  toolResultText,
} from "../src/project"

const at = 1_700_000_000_000

describe("message deltas", () => {
  test("assistant text and thinking deltas carry their content index", () => {
    expect(projectDelta({ type: "text_delta", contentIndex: 2, delta: "Hel" })).toEqual({
      contentIndex: 2,
      text: "Hel",
    })
    expect(projectDelta({ type: "thinking_delta", contentIndex: 0, delta: "Hmm" })).toEqual({
      contentIndex: 0,
      thinking: "Hmm",
    })
  })

  test("the other assistant stream events carry no prose and project to nothing", () => {
    for (const type of ["start", "text_start", "text_end", "thinking_start", "thinking_end", "toolcall_start", "toolcall_delta", "toolcall_end", "done", "error"]) {
      expect(projectDelta({ type, contentIndex: 0 })).toBeUndefined()
    }
  })
})

describe("the record projection", () => {
  test("an assistant message becomes thinking, text and tool-call blocks in order", () => {
    const record = projectMessage(
      {
        role: "assistant",
        timestamp: at,
        content: [
          { type: "thinking", thinking: "weighing the options" },
          { type: "text", text: "Reading the file." },
          { type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/app.ts" } },
        ],
      },
      at,
    )

    expect(record).toEqual({
      kind: "message",
      role: "assistant",
      at,
      blocks: [
        { type: "thinking", thinking: "weighing the options", truncated: false },
        { type: "text", text: "Reading the file." },
        { type: "toolCall", toolCallId: "call-1", name: "read", input: { path: "src/app.ts" } },
      ],
    })
  })

  test("thinking longer than the cap is cut and marked truncated, not dropped", () => {
    const thinking = "t".repeat(RECORD_TEXT_CAP + 500)
    const record = projectMessage(
      { role: "assistant", timestamp: at, content: [{ type: "thinking", thinking }] },
      at,
    )
    const block = record?.blocks[0]
    expect(block?.type).toBe("thinking")
    if (block?.type === "thinking") {
      expect(block.thinking.length).toBe(RECORD_TEXT_CAP)
      expect(block.truncated).toBe(true)
    }
  })

  test("a user message projects its text and names an image to fetch later", () => {
    const record = projectMessage(
      {
        role: "user",
        timestamp: at,
        content: [
          { type: "text", text: "look at this" },
          { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
        ],
      },
      at,
      { entryId: "entry-7" },
    )

    expect(record).toEqual({
      entryId: "entry-7",
      kind: "message",
      role: "user",
      at,
      blocks: [
        { type: "text", text: "look at this" },
        { type: "image", ref: "entry-7", mimeType: "image/png" },
      ],
    })
  })

  test("a plain-string user message is one text block", () => {
    expect(projectMessage({ role: "user", timestamp: at, content: "hello" }, at)?.blocks).toEqual([
      { type: "text", text: "hello" },
    ])
  })

  test("a tool result is one capped block that keeps its error flag and tool name", () => {
    const body = "e".repeat(RECORD_TEXT_CAP + 10)
    const record = projectMessage(
      {
        role: "toolResult",
        timestamp: at,
        toolCallId: "call-1",
        toolName: "bash",
        isError: true,
        content: [{ type: "text", text: body }],
      },
      at,
    )

    expect(record).toMatchObject({
      kind: "message",
      role: "toolResult",
      toolName: "bash",
      at,
    })
    const block = record?.blocks[0]
    expect(block?.type).toBe("toolResult")
    if (block?.type === "toolResult") {
      expect(block.toolCallId).toBe("call-1")
      expect(block.toolName).toBe("bash")
      expect(block.isError).toBe(true)
      expect(block.text.length).toBe(RECORD_TEXT_CAP)
      expect(block.truncated).toBe(true)
    }
  })

  test("an assistant failure keeps its error text and its usage", () => {
    const record = projectMessage(
      {
        role: "assistant",
        timestamp: at,
        content: [],
        errorMessage: "provider refused the request",
        usage: { input: 12, output: 0, cacheRead: 3, cacheWrite: 4 },
      },
      at,
    )

    expect(record?.blocks).toEqual([
      { type: "text", text: "provider refused the request" },
      { type: "usage", input: 12, output: 0, cacheRead: 3, cacheWrite: 4 },
    ])
  })

  test("a custom message projects as a custom record", () => {
    expect(
      projectMessage(
        { role: "custom", customType: "piswitch:origin", content: "sent from the web", timestamp: at },
        at,
      ),
    ).toMatchObject({ kind: "custom", role: "custom", blocks: [{ type: "text", text: "sent from the web" }] })
  })

  test("a system message is not part of the transcript projection", () => {
    expect(projectMessage({ role: "system", content: "prompt", timestamp: at }, at)).toBeUndefined()
  })

  test("a failed turn is marked so the browser can draw it as an error", () => {
    const record = projectMessage(
      { role: "assistant", timestamp: at, content: [{ type: "text", text: "upstream 529" }], stopReason: "error" },
      at,
    )
    expect(record?.meta).toEqual({ stopReason: "error" })
    expect(projectMessage({ role: "assistant", timestamp: at, content: [], stopReason: "stop" }, at)?.meta).toBeUndefined()
  })
})

describe("tool activity", () => {
  test("start carries the call and its arguments, without output", () => {
    expect(
      projectToolStart({
        type: "tool_execution_start",
        toolCallId: "call-1",
        toolName: "bash",
        args: { command: "bun test" },
      }),
    ).toEqual({ phase: "start", toolCallId: "call-1", name: "bash", args: { command: "bun test" } })
  })

  test("update carries the streamed output so far", () => {
    expect(
      projectToolUpdate({
        type: "tool_execution_update",
        toolCallId: "call-1",
        toolName: "bash",
        partialResult: { content: [{ type: "text", text: "running the suite…" }] },
      }),
    ).toEqual({ phase: "update", toolCallId: "call-1", name: "bash", text: "running the suite…" })
  })

  test("end carries the output, the error flag and the duration", () => {
    expect(
      projectToolEnd({
        type: "tool_execution_end",
        toolCallId: "call-1",
        toolName: "bash",
        result: { content: [{ type: "text", text: "14 passed" }] },
        isError: false,
        durationMs: 312,
      }),
    ).toEqual({
      phase: "end",
      toolCallId: "call-1",
      name: "bash",
      text: "14 passed",
      isError: false,
      durationMs: 312,
    })
  })

  test("streamed and final output are capped like any block body", () => {
    const body = "o".repeat(RECORD_TEXT_CAP + 1)
    const end = projectToolEnd({
      type: "tool_execution_end",
      toolCallId: "call-1",
      toolName: "bash",
      result: { content: [{ type: "text", text: body }] },
      isError: false,
    })
    expect(end.text?.length).toBe(RECORD_TEXT_CAP)
  })

  test("tool results are read from the shapes pi's tools return", () => {
    expect(toolResultText("plain")).toBe("plain")
    expect(toolResultText({ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] })).toBe(
      "a\nb",
    )
    expect(toolResultText({ content: "already a string" })).toBe("already a string")
    expect(toolResultText(undefined)).toBe("")
    expect(toolResultText({ unexpected: true })).toBe("")
  })
})

describe("session entries become records", () => {
  test("a message entry keeps its entry id, so the browser can page and fetch its body", () => {
    const record = projectEntry({
      type: "message",
      id: "entry-7",
      parentId: null,
      timestamp: "2024-12-03T14:00:01.000Z",
      message: { role: "user", content: "hello", timestamp: at },
    })
    expect(record).toEqual({
      entryId: "entry-7",
      kind: "message",
      role: "user",
      at,
      blocks: [{ type: "text", text: "hello" }],
    })
  })

  test("a custom message entry is a custom record, with its id", () => {
    expect(
      projectEntry({
        type: "custom_message",
        id: "entry-8",
        parentId: "entry-7",
        timestamp: "2024-12-03T14:00:02.000Z",
        customType: "my-extension",
        content: "injected context",
        display: true,
      }),
    ).toMatchObject({ entryId: "entry-8", kind: "custom", role: "custom" })
  })

  test("a compaction entry is a capped summary with the entries it kept", () => {
    const summary = "s".repeat(RECORD_TEXT_CAP + 1)
    const record = projectEntry({
      type: "compaction",
      id: "entry-9",
      parentId: "entry-8",
      timestamp: "2024-12-03T14:10:00.000Z",
      summary,
      firstKeptEntryId: "entry-4",
      tokensBefore: 50_000,
    })
    expect(record?.kind).toBe("compaction")
    expect(record?.blocks).toEqual([{ type: "text", text: summary.slice(0, RECORD_TEXT_CAP) }])
    expect(record?.meta).toEqual({ firstKeptEntryId: "entry-4", tokensBefore: 50_000 })
  })

  test("what the transcript never draws projects to nothing", () => {
    for (const entry of [
      { type: "message", id: "e1", parentId: null, message: { role: "system", content: "prompt" } },
      { type: "custom", id: "e2", parentId: null, customType: "piswitch:origin", data: {} },
      { type: "model_change", id: "e3", parentId: null, provider: "openai", modelId: "gpt-4o" },
      { type: "thinking_level_change", id: "e4", parentId: null, thinkingLevel: "high" },
      { type: "usage", id: "e5", parentId: null, kind: "cache_warm" },
      { type: "label", id: "e6", parentId: null, targetId: "e1", label: "checkpoint" },
      { type: "branch_summary", id: "e7", parentId: null, fromId: "e1", summary: "other path" },
      { type: "context_edit", id: "e8", parentId: null, targetId: "e1", replacement: null },
      { type: "session_info", id: "e9", parentId: null, name: "renamed" },
    ]) {
      expect(projectEntry(entry)).toBeUndefined()
    }
  })

  test("an origin marker names the entry the web sent, and is never a record itself", () => {
    const branch = [
      { type: "message", id: "u0", parentId: null, message: { role: "user", content: "from the web" } },
      {
        type: "custom",
        id: "o0",
        parentId: "u0",
        customType: "piswitch:origin",
        data: { requestId: "r1", origin: "web", entryId: "u0" },
      },
      { type: "message", id: "u1", parentId: "o0", message: { role: "user", content: "typed here" } },
    ]
    const origins = projectOrigins(branch)

    expect(projectEntry(branch[0], origins)?.origin).toBe("web")
    expect(projectEntry(branch[2], origins)?.origin).toBeUndefined()
    expect(projectEntry(branch[1], origins)).toBeUndefined()
  })

  test("a marker with no entry it can name contributes nothing", () => {
    const origins = projectOrigins([
      { type: "custom", id: "o0", parentId: null, customType: "piswitch:origin", data: undefined },
      { type: "custom", id: "o1", parentId: null, customType: "piswitch:origin", data: { origin: "web" } },
      { type: "custom", id: "o2", parentId: null, customType: "italics", data: { entryId: "u0", origin: "web" } },
      { type: "custom", id: "o3", parentId: null, customType: "piswitch:origin", data: { entryId: "u0" } },
    ])
    expect(origins.size).toBe(0)
  })
})

describe("compaction, queue and thinking level", () => {
  test("a compaction start carries its reason and whether the turn is retried", () => {
    expect(projectCompaction({ phase: "start", reason: "overflow", willRetry: true })).toEqual({
      phase: "start",
      reason: "overflow",
      willRetry: true,
    })
  })

  test("a completed compaction carries the entry id and a capped summary", () => {
    const summary = "s".repeat(RECORD_TEXT_CAP + 1)
    const projection = projectCompaction({
      phase: "end",
      reason: "threshold",
      entryId: "entry-9",
      summary,
      firstKeptEntryId: "entry-4",
    })
    expect(projection.phase).toBe("end")
    expect(projection.entryId).toBe("entry-9")
    expect(projection.firstKeptEntryId).toBe("entry-4")
    expect(projection.summary?.length).toBe(RECORD_TEXT_CAP)
  })

  test("a failed compaction says it was aborted or names the error", () => {
    expect(projectCompaction({ phase: "end", reason: "manual", aborted: true })).toEqual({
      phase: "end",
      reason: "manual",
      aborted: true,
    })
    expect(
      projectCompaction({ phase: "end", reason: "threshold", errorMessage: "summariser timed out" }),
    ).toMatchObject({ errorMessage: "summariser timed out" })
  })

  test("the queue projection is the two lists pi keeps", () => {
    expect(projectQueue(["steer this"], ["then tests", "then commit"])).toEqual({
      steering: ["steer this"],
      followUp: ["then tests", "then commit"],
    })
  })
})

describe("origin in the projection", () => {
  test("a web-sent user message carries the web origin", () => {
    const record = projectMessage(
      { role: "user", content: "from the browser", timestamp: 1 },
      1,
      { origin: "web" },
    )
    expect(record).toMatchObject({ role: "user", origin: "web" })
  })
})
