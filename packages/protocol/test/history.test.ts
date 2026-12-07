import { describe, expect, test } from "bun:test"
import {
  HISTORY_PAGE_LIMIT,
  HISTORY_PAGE_MAX_BYTES,
  HISTORY_RING_MAX_BYTES,
  HISTORY_RING_MAX_RECORDS,
  checkRead,
  checkWrite,
  historyBlobErrorFrameSchema,
  historyBlobErrorReplySchema,
  historyBlobFrameSchema,
  historyBlobReplySchema,
  historyBlobRequestSchema,
  historyPageErrorFrameSchema,
  historyPageErrorReplySchema,
  historyPageFrameSchema,
  historyPageReplySchema,
  historyPageRequestSchema,
  historySubscribeSchema,
  instanceSnapshotSchema,
  sessionEntryIdSchema,
  sessionEventSchemaFor,
  sessionHeadSchema,
} from "../src/index"

const record = {
  entryId: "entry-7",
  kind: "message" as const,
  role: "assistant" as const,
  at: 1_700_000_000_000,
  blocks: [{ type: "text" as const, text: "Done." }],
}

const page = {
  requestId: "req-1",
  records: [record],
  leafId: "entry-7",
  entryCount: 12,
  hasOlder: true,
  truncatedByBytes: false,
}

describe("the instance snapshot", () => {
  test("it carries the session identity, the leaf, the count, completeness and the tail", () => {
    const frame = {
      v: 1,
      type: "instance.snapshot",
      seq: 9,
      instanceId: "instance-1",
      sessionId: "session-1",
      leafId: "entry-7",
      entryCount: 12,
      complete: false,
      oldestEntryId: "entry-3",
      records: [record],
    }
    expect(checkWrite(instanceSnapshotSchema, frame)).toBe(true)
  })

  test("an unknown identity is a null, not an omission: the browser can tell", () => {
    const frame = {
      v: 1,
      type: "instance.snapshot",
      seq: 9,
      instanceId: "instance-1",
      sessionId: null,
      leafId: null,
      entryCount: 0,
      complete: true,
      records: [],
    }
    expect(checkWrite(instanceSnapshotSchema, frame)).toBe(true)
    expect(checkWrite(instanceSnapshotSchema, { ...frame, sessionId: undefined })).toBe(false)
  })

  test("a streaming turn is optional and shaped like the live one", () => {
    const frame = {
      v: 1,
      type: "instance.snapshot",
      seq: 9,
      instanceId: "instance-1",
      sessionId: "session-1",
      leafId: null,
      entryCount: 1,
      complete: true,
      records: [],
      streaming: { text: "half a sen", thinking: "", runningTools: ["call-1"] },
    }
    expect(checkWrite(instanceSnapshotSchema, frame)).toBe(true)
    expect(
      checkWrite(instanceSnapshotSchema, { ...frame, streaming: { partial: "raw payload" } }),
    ).toBe(false)
  })

  test("a snapshot does not carry the ring's bookkeeping", () => {
    expect(
      checkWrite(instanceSnapshotSchema, {
        v: 1,
        type: "instance.snapshot",
        seq: 9,
        instanceId: "instance-1",
        sessionId: "session-1",
        leafId: null,
        entryCount: 0,
        complete: true,
        records: [],
        bytes: 12,
      }),
    ).toBe(false)
  })
})

describe("session head and entry id", () => {
  test("the head is written without ids and fanned out with them", () => {
    expect(
      checkWrite(sessionHeadSchema, {
        v: 1,
        type: "session.head",
        seq: 4,
        instanceId: "instance-1",
        sessionId: "session-1",
        leafId: "entry-7",
        entryCount: 12,
      }),
    ).toBe(true)
    expect(sessionEventSchemaFor("session.entry_id")?.type).toBe("object")
  })

  test("an entry id frame names exactly one entry", () => {
    expect(
      checkWrite(sessionEntryIdSchema, {
        v: 1,
        type: "session.entry_id",
        seq: 5,
        instanceId: "instance-1",
        entryId: "entry-7",
      }),
    ).toBe(true)
  })

  test("the projected event form of entry id is the frame minus the stamping", () => {
    expect(
      checkRead(sessionEventSchemaFor("session.entry_id")!, { v: 1, type: "session.entry_id", entryId: "entry-7" }),
    ).toBe(true)
  })
})

describe("history requests and replies", () => {
  test("a page request names a direction, a budget and the active branch", () => {
    expect(
      checkWrite(historyPageRequestSchema, {
        v: 1,
        type: "history.page",
        requestId: "req-1",
        instanceId: "instance-1",
        beforeEntryId: "entry-3",
        limit: HISTORY_PAGE_LIMIT,
        maxBytes: HISTORY_PAGE_MAX_BYTES,
        branch: "active",
      }),
    ).toBe(true)
    expect(
      checkWrite(historyPageRequestSchema, {
        v: 1,
        type: "history.page",
        requestId: "req-1",
        instanceId: "instance-1",
        afterEntryId: "entry-3",
        limit: HISTORY_PAGE_LIMIT,
        maxBytes: HISTORY_PAGE_MAX_BYTES,
        branch: "active",
      }),
    ).toBe(true)
  })

  test("a page request is bounded: no unbounded limit, no other branch, no stray fields", () => {
    const request = {
      v: 1,
      type: "history.page",
      requestId: "req-1",
      instanceId: "instance-1",
      limit: HISTORY_PAGE_LIMIT,
      maxBytes: HISTORY_PAGE_MAX_BYTES,
      branch: "active",
    }
    expect(checkWrite(historyPageRequestSchema, request)).toBe(true)
    expect(checkWrite(historyPageRequestSchema, { ...request, limit: 0 })).toBe(false)
    expect(checkWrite(historyPageRequestSchema, { ...request, branch: "all" })).toBe(false)
    expect(checkWrite(historyPageRequestSchema, { ...request, entries: [] })).toBe(false)
  })

  test("a page reply and the frame the browser receives differ only by the instance id", () => {
    const reply = { v: 1 as const, type: "history.page" as const, ...page }
    expect(checkWrite(historyPageReplySchema, reply)).toBe(true)
    expect(checkWrite(historyPageFrameSchema, reply)).toBe(false)
    expect(checkWrite(historyPageFrameSchema, { ...reply, instanceId: "instance-1" })).toBe(true)
  })

  test("an unknown cursor is an explicit error, both as written and as relayed", () => {
    const error = { v: 1 as const, type: "history.page" as const, requestId: "req-1", ok: false as const, code: "unknown_cursor" as const }
    expect(checkWrite(historyPageErrorReplySchema, error)).toBe(true)
    expect(checkWrite(historyPageErrorFrameSchema, { ...error, instanceId: "instance-1" })).toBe(true)
    expect(checkWrite(historyPageErrorReplySchema, { ...error, code: "cursor_gone" })).toBe(false)
  })

  test("a blob request names one entry and one part", () => {
    const request = {
      v: 1 as const,
      type: "history.blob.get" as const,
      requestId: "req-2",
      instanceId: "instance-1",
      entryId: "entry-7",
    }
    expect(checkWrite(historyBlobRequestSchema, { ...request, part: "thinking" })).toBe(true)
    expect(checkWrite(historyBlobRequestSchema, { ...request, part: "toolResult" })).toBe(true)
    expect(checkWrite(historyBlobRequestSchema, { ...request, part: "image" })).toBe(true)
    expect(checkWrite(historyBlobRequestSchema, { ...request, part: "summary" })).toBe(false)
  })

  test("a text body and an image body are both valid blob replies", () => {
    const base = { v: 1 as const, type: "history.blob.get" as const, requestId: "req-2", ok: true as const, entryId: "entry-7" }
    expect(checkWrite(historyBlobReplySchema, { ...base, part: "toolResult", text: "1.4 MB of it" })).toBe(true)
    expect(checkWrite(historyBlobReplySchema, { ...base, part: "image", data: "iVBORw0KGgo=", mimeType: "image/png" })).toBe(true)
    expect(checkWrite(historyBlobFrameSchema, { ...base, instanceId: "instance-1", part: "thinking", text: "why" })).toBe(true)
  })

  test("a missing body is an explicit error", () => {
    const error = { v: 1 as const, type: "history.blob.get" as const, requestId: "req-2", ok: false as const, code: "not_found" as const }
    expect(checkWrite(historyBlobErrorReplySchema, error)).toBe(true)
    expect(checkWrite(historyBlobErrorFrameSchema, { ...error, instanceId: "instance-1" })).toBe(true)
  })

  test("a browser subscribes to one instance's snapshot", () => {
    expect(checkWrite(historySubscribeSchema, { v: 1, type: "history.subscribe", instanceId: "instance-1" })).toBe(true)
  })

  test("the ring and page budgets are the ones the history research measured", () => {
    expect(HISTORY_PAGE_LIMIT).toBe(50)
    expect(HISTORY_PAGE_MAX_BYTES).toBe(262_144)
    expect(HISTORY_RING_MAX_RECORDS).toBe(50)
    expect(HISTORY_RING_MAX_BYTES).toBe(262_144)
  })
})
