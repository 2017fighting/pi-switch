import { describe, expect, test } from "bun:test"
import {
  HISTORY_PAGE_MAX_BYTES,
  RECORD_TEXT_CAP,
  checkWrite,
  historyBlobReplySchema,
  historyPageReplySchema,
  type Envelope,
  type HistoryReply,
} from "@piswitch/protocol"
import {
  HistoryBridge,
  committedEntryId,
  headEvent,
  type SessionEntryLike,
  type SessionReader,
} from "../src/history"

const at = "2024-12-03T14:00:00.000Z"

function messageEntry(id: string, parentId: string | null, message: Record<string, unknown>): SessionEntryLike {
  return { type: "message", id, parentId, timestamp: at, message: message as never }
}

/** A session of `turns` user/assistant pairs plus any entries the test prepends. */
function scriptedSession(entries: SessionEntryLike[]): SessionReader {
  return {
    getSessionId: () => "session-1",
    getLeafId: () => entries[entries.length - 1]?.id ?? null,
    getEntryCount: () => entries.length,
    getBranch: () => entries,
    getEntry: (id) => entries.find((entry) => entry.id === id),
  }
}

function conversation(turns: number): SessionEntryLike[] {
  const entries: SessionEntryLike[] = []
  for (let index = 0; index < turns; index += 1) {
    entries.push(messageEntry(`u${index}`, null, { role: "user", content: `question ${index}`, timestamp: 1 }))
    entries.push(
      messageEntry(`a${index}`, `u${index}`, {
        role: "assistant",
        content: [{ type: "text", text: `answer ${index}` }],
        timestamp: 2,
      }),
    )
  }
  return entries
}

function bridgeFor(session: SessionReader | undefined): { bridge: HistoryBridge; replies: HistoryReply[] } {
  const replies: HistoryReply[] = []
  const bridge = new HistoryBridge({ read: () => session, send: (reply) => replies.push(reply) })
  return { bridge, replies }
}

function pageRequest(fields: Record<string, unknown> = {}): Envelope {
  return {
    v: 1,
    type: "history.page",
    requestId: "req-1",
    instanceId: "instance-1",
    limit: 50,
    maxBytes: HISTORY_PAGE_MAX_BYTES,
    branch: "active",
    ...fields,
  }
}

function blobRequest(fields: Record<string, unknown>): Envelope {
  return {
    v: 1,
    type: "history.blob.get",
    requestId: "req-2",
    instanceId: "instance-1",
    ...fields,
  }
}

describe("paging the active branch", () => {
  test("with no cursor it answers the tail, and says there is more behind it", () => {
    const { bridge, replies } = bridgeFor(scriptedSession(conversation(40)))
    expect(bridge.handleFrame(pageRequest())).toBe(true)

    expect(replies).toHaveLength(1)
    const reply = replies[0]
    expect(checkWrite(historyPageReplySchema, reply)).toBe(true)
    if (reply.type !== "history.page" || !("records" in reply)) throw new Error("expected a page")
    expect(reply.records).toHaveLength(50)
    expect(reply.records[reply.records.length - 1].entryId).toBe("a39")
    expect(reply.leafId).toBe("a39")
    expect(reply.entryCount).toBe(80)
    expect(reply.hasOlder).toBe(true)
    expect(reply.truncatedByBytes).toBe(false)
  })

  test("a short session is one whole page", () => {
    const { bridge, replies } = bridgeFor(scriptedSession(conversation(3)))
    bridge.handleFrame(pageRequest())
    const reply = replies[0]
    if (reply.type !== "history.page" || !("records" in reply)) throw new Error("expected a page")
    expect(reply.records).toHaveLength(6)
    expect(reply.records[0].entryId).toBe("u0")
    expect(reply.hasOlder).toBe(false)
  })

  test("beforeEntryId pages backward, exclusive of the cursor, oldest record first", () => {
    const { bridge, replies } = bridgeFor(scriptedSession(conversation(40)))
    bridge.handleFrame(pageRequest({ beforeEntryId: "a30" }))

    const reply = replies[0]
    if (reply.type !== "history.page" || !("records" in reply)) throw new Error("expected a page")
    expect(reply.records).toHaveLength(50)
    expect(reply.records[0].entryId).toBe("a5")
    expect(reply.records[reply.records.length - 1].entryId).toBe("u30")
    expect(reply.hasOlder).toBe(true)

    const next = bridgeFor(scriptedSession(conversation(40)))
    next.bridge.handleFrame(pageRequest({ beforeEntryId: "u1" }))
    const first = next.replies[0]
    if (first.type !== "history.page" || !("records" in first)) throw new Error("expected a page")
    expect(first.records.map((record) => record.entryId)).toEqual(["u0", "a0"])
    expect(first.hasOlder).toBe(false)
  })

  test("afterEntryId pages forward, so a browser can catch up", () => {
    const { bridge, replies } = bridgeFor(scriptedSession(conversation(3)))
    bridge.handleFrame(pageRequest({ afterEntryId: "a0" }))

    const reply = replies[0]
    if (reply.type !== "history.page" || !("records" in reply)) throw new Error("expected a page")
    expect(reply.records.map((record) => record.entryId)).toEqual(["u1", "a1", "u2", "a2"])
    expect(reply.leafId).toBe("a2")
  })

  test("a cursor the branch does not hold is an explicit unknown_cursor, never the newest page", () => {
    const { bridge, replies } = bridgeFor(scriptedSession(conversation(3)))
    bridge.handleFrame(pageRequest({ beforeEntryId: "entry-never-existed" }))

    expect(replies).toHaveLength(1)
    expect(replies[0]).toMatchObject({ type: "history.page", requestId: "req-1", ok: false, code: "unknown_cursor" })
  })

  test("the count stops a page before the byte budget does", () => {
    const { bridge, replies } = bridgeFor(scriptedSession(conversation(10)))
    bridge.handleFrame(pageRequest({ limit: 3 }))

    const reply = replies[0]
    if (reply.type !== "history.page" || !("records" in reply)) throw new Error("expected a page")
    expect(reply.records).toHaveLength(3)
    expect(reply.truncatedByBytes).toBe(false)
    expect(reply.hasOlder).toBe(true)
  })

  test("the byte budget stops a page and says so", () => {
    const entries: SessionEntryLike[] = []
    for (let index = 0; index < 12; index += 1) {
      entries.push(
        messageEntry(`u${index}`, null, {
          role: "user",
          content: "x".repeat(RECORD_TEXT_CAP),
          timestamp: 1,
        }),
      )
    }
    const { bridge, replies } = bridgeFor(scriptedSession(entries))
    bridge.handleFrame(pageRequest({ maxBytes: 5000 }))

    const reply = replies[0]
    if (reply.type !== "history.page" || !("records" in reply)) throw new Error("expected a page")
    expect(reply.records.length).toBeGreaterThan(0)
    expect(reply.records.length).toBeLessThan(12)
    expect(reply.truncatedByBytes).toBe(true)
    expect(reply.hasOlder).toBe(true)
  })

  test("a page holds one record even when that record alone passes the budget", () => {
    const entries = [
      messageEntry("u0", null, { role: "user", content: "short", timestamp: 1 }),
      messageEntry("u1", "u0", { role: "user", content: "y".repeat(RECORD_TEXT_CAP), timestamp: 2 }),
    ]
    const { bridge, replies } = bridgeFor(scriptedSession(entries))
    bridge.handleFrame(pageRequest({ maxBytes: 100 }))

    const reply = replies[0]
    if (reply.type !== "history.page" || !("records" in reply)) throw new Error("expected a page")
    expect(reply.records).toHaveLength(1)
    expect(reply.records[0].entryId).toBe("u1")
  })

  test("entries the transcript never draws do not become records, and do not break a cursor", () => {
    const entries = [
      messageEntry("u0", null, { role: "user", content: "hi", timestamp: 1 }),
      { type: "model_change", id: "m1", parentId: "u0", timestamp: at, provider: "openai", modelId: "gpt-4o" },
      messageEntry("a0", "m1", { role: "assistant", content: [{ type: "text", text: "hello" }], timestamp: 2 }),
    ]
    const { bridge, replies } = bridgeFor(scriptedSession(entries))
    bridge.handleFrame(pageRequest({ beforeEntryId: "a0" }))

    const reply = replies[0]
    if (reply.type !== "history.page" || !("records" in reply)) throw new Error("expected a page")
    expect(reply.records.map((record) => record.entryId)).toEqual(["u0"])
  })

  test("a user entry the web sent is drawn as sent from the web, on a page read back from disk", () => {
    const entries = [
      messageEntry("u0", null, { role: "user", content: "typed here", timestamp: 1 }),
      messageEntry("a0", "u0", { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 2 }),
      messageEntry("u1", "a0", { role: "user", content: "sent from the phone", timestamp: 3 }),
      { type: "custom", id: "o1", parentId: "u1", timestamp: at, customType: "piswitch:origin", data: { requestId: "r1", origin: "web", entryId: "u1" } },
    ]
    const { bridge, replies } = bridgeFor(scriptedSession(entries))
    bridge.handleFrame(pageRequest())

    const reply = replies[0]
    if (reply.type !== "history.page" || !("records" in reply)) throw new Error("expected a page")
    expect(reply.records.map((record) => [record.entryId, record.origin])).toEqual([
      ["u0", undefined],
      ["a0", undefined],
      ["u1", "web"],
    ])
  })

  test("a page window that stops before the marker still knows which records the web sent", () => {
    const entries = [
      messageEntry("u0", null, { role: "user", content: "sent from the phone", timestamp: 1 }),
      messageEntry("a0", "u0", { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 2 }),
      // The marker is written after the user entry, so it sits past the page above.
      { type: "custom", id: "o0", parentId: "a0", timestamp: at, customType: "piswitch:origin", data: { requestId: "r1", origin: "web", entryId: "u0" } },
    ]
    const { bridge, replies } = bridgeFor(scriptedSession(entries))
    bridge.handleFrame(pageRequest({ beforeEntryId: "o0" }))

    const reply = replies[0]
    if (reply.type !== "history.page" || !("records" in reply)) throw new Error("expected a page")
    expect(reply.records.map((record) => [record.entryId, record.origin])).toEqual([
      ["u0", "web"],
      ["a0", undefined],
    ])
  })

  test("a request for some other family is not answered", () => {
    const { bridge, replies } = bridgeFor(scriptedSession(conversation(1)))
    expect(bridge.handleFrame({ v: 1, type: "session.run", phase: "start" })).toBe(false)
    expect(replies).toEqual([])
  })

  test("a malformed page request is not answered", () => {
    const { bridge, replies } = bridgeFor(scriptedSession(conversation(1)))
    expect(bridge.handleFrame(pageRequest({ limit: 0 }))).toBe(false)
    expect(bridge.handleFrame(pageRequest({ branch: "all" }))).toBe(false)
    expect(replies).toEqual([])
  })
})

describe("bodies fetched on demand", () => {
  test("full thinking beyond the cap comes back whole", () => {
    const thinking = "t".repeat(9000)
    const entries = [
      messageEntry("a0", null, {
        role: "assistant",
        content: [
          { type: "thinking", thinking },
          { type: "text", text: "done" },
        ],
        timestamp: 2,
      }),
    ]
    const { bridge, replies } = bridgeFor(scriptedSession(entries))
    expect(bridge.handleFrame(blobRequest({ entryId: "a0", part: "thinking" }))).toBe(true)

    expect(replies[0]).toMatchObject({ type: "history.blob.get", ok: true, entryId: "a0", part: "thinking" })
    if (replies[0].type === "history.blob.get" && "text" in replies[0]) {
      expect(replies[0].text).toHaveLength(9000)
    }
  })

  test("a tool result beyond the cap comes back whole", () => {
    const body = "r".repeat(RECORD_TEXT_CAP * 40)
    const entries = [
      messageEntry("r0", null, {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "bash",
        isError: false,
        content: [{ type: "text", text: body }],
        timestamp: 2,
      }),
    ]
    const { bridge, replies } = bridgeFor(scriptedSession(entries))
    bridge.handleFrame(blobRequest({ entryId: "r0", part: "toolResult" }))

    expect(checkWrite(historyBlobReplySchema, replies[0])).toBe(true)
    if (replies[0].type === "history.blob.get" && "text" in replies[0]) {
      expect(replies[0].text).toHaveLength(body.length)
    }
  })

  test("image bytes come back base64 with their mime type", () => {
    const entries = [
      messageEntry("i0", null, {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
        ],
        timestamp: 1,
      }),
    ]
    const { bridge, replies } = bridgeFor(scriptedSession(entries))
    bridge.handleFrame(blobRequest({ entryId: "i0", part: "image" }))

    expect(replies[0]).toMatchObject({ ok: true, entryId: "i0", part: "image", data: "iVBORw0KGgo=", mimeType: "image/png" })
  })

  test("an entry with no body of the part asked for is an explicit not_found", () => {
    const entries = [messageEntry("u0", null, { role: "user", content: "just text", timestamp: 1 })]
    const { bridge, replies } = bridgeFor(scriptedSession(entries))
    bridge.handleFrame(blobRequest({ entryId: "u0", part: "thinking" }))
    bridge.handleFrame(blobRequest({ entryId: "missing", part: "toolResult" }))

    expect(replies).toEqual([
      { v: 1, type: "history.blob.get", requestId: "req-2", ok: false, code: "not_found" },
      { v: 1, type: "history.blob.get", requestId: "req-2", ok: false, code: "not_found" },
    ])
  })

  test("no session to read leaves the request unanswered rather than inventing one", () => {
    const { bridge, replies } = bridgeFor(undefined)
    expect(bridge.handleFrame(pageRequest())).toBe(true)
    expect(bridge.handleFrame(blobRequest({ entryId: "u0", part: "thinking" }))).toBe(true)
    expect(replies).toEqual([])
  })
})

describe("announcing where the session stands", () => {
  test("the head names the session, the leaf and the entry count", () => {
    const session = scriptedSession(conversation(2))
    expect(headEvent(session)).toEqual({
      v: 1,
      type: "session.head",
      sessionId: "session-1",
      leafId: "a1",
      entryCount: 4,
    })
  })

  test("the entry id is the leaf pi wrote, one macrotask after the record", () => {
    const written: SessionEntryLike[] = [
      ...conversation(1),
      messageEntry("a1", "a0", { role: "assistant", content: [{ type: "text", text: "late" }], timestamp: 3 }),
    ]
    expect(committedEntryId(scriptedSession(written), "a0")).toBe("a1")
  })

  test("a leaf that has not moved yet names no entry", () => {
    expect(committedEntryId(scriptedSession(conversation(1)), "a0")).toBeUndefined()
    expect(committedEntryId(scriptedSession([]), null)).toBeUndefined()
  })

  test("a leaf that does not hang off the leaf the handler saw is not our entry", () => {
    // A parallel tool result moved the leaf: our record stays positional.
    const moved: SessionEntryLike[] = [
      ...conversation(2),
      messageEntry("r9", "u1", { role: "toolResult", toolCallId: "c", toolName: "read", content: [], timestamp: 3 }),
    ]
    expect(committedEntryId(scriptedSession(moved), "a0")).toBeUndefined()
  })
})
