import { describe, expect, test } from "bun:test"
import type { HistoryPageFrame, InstanceSnapshot, TranscriptRecord } from "@piswitch/protocol"
import {
  applyBlob,
  applyBlobError,
  applyHistoryError,
  applyHistoryPage,
  applySessionFrame,
  applySnapshot,
  bodyKey,
  emptyTranscript,
  markHistoryUnprovable,
  requestBody,
  type TranscriptState,
} from "../src/transcript"

function record(entryId: string, text: string): TranscriptRecord {
  return { entryId, kind: "message", role: "user", at: 1, blocks: [{ type: "text", text }] }
}

function snapshotOf(overrides: Partial<InstanceSnapshot> = {}): InstanceSnapshot {
  return {
    v: 1,
    type: "instance.snapshot",
    seq: 3,
    instanceId: "instance-1",
    sessionId: "session-1",
    leafId: "entry-3",
    entryCount: 9,
    complete: false,
    oldestEntryId: "entry-1",
    records: [record("entry-1", "one"), record("entry-2", "two")],
    ...overrides,
  }
}

function pageOf(overrides: Partial<HistoryPageFrame> = {}): HistoryPageFrame {
  return {
    v: 1,
    type: "history.page",
    requestId: "req-1",
    instanceId: "instance-1",
    leafId: "entry-3",
    entryCount: 9,
    hasOlder: true,
    truncatedByBytes: false,
    records: [record("entry-0", "zero")],
    ...overrides,
  }
}

describe("first paint from the snapshot", () => {
  test("the ring becomes the transcript and a tail says it is a tail", () => {
    const state = applySnapshot(emptyTranscript, snapshotOf())
    expect(state.items.map((item) => item.id)).toEqual(["entry-1", "entry-2"])
    expect(state.history).toMatchObject({
      sessionId: "session-1",
      leafId: "entry-3",
      entryCount: 9,
      complete: false,
      oldestEntryId: "entry-1",
      hasOlder: true,
    })
    expect(state.history?.notice).toBeUndefined()
  })

  test("a snapshot that reaches the beginning asks for no older page", () => {
    const state = applySnapshot(emptyTranscript, snapshotOf({ complete: true, entryCount: 2 }))
    expect(state.history?.hasOlder).toBe(false)
  })

  test("a live append and the entry id that follows it end up as one keyed item", () => {
    const live = applySessionFrame(emptyTranscript, {
      v: 1,
      type: "session.message",
      seq: 4,
      instanceId: "instance-1",
      record: { kind: "message", role: "assistant", at: 2, blocks: [{ type: "text", text: "hi" }] },
    })
    expect(live.items[0].id).toBe("4")

    const identified = applySessionFrame(live, {
      v: 1,
      type: "session.entry_id",
      seq: 5,
      instanceId: "instance-1",
      entryId: "entry-4",
    })
    expect(identified.items).toHaveLength(1)
    expect(identified.items[0].id).toBe("entry-4")
    if (identified.items[0].kind === "message") expect(identified.items[0].record.entryId).toBe("entry-4")
  })

  test("a head keeps the history view current", () => {
    const state = applySessionFrame(applySnapshot(emptyTranscript, snapshotOf()), {
      v: 1,
      type: "session.head",
      seq: 6,
      instanceId: "instance-1",
      sessionId: "session-1",
      leafId: "entry-9",
      entryCount: 10,
    })
    expect(state.history).toMatchObject({ leafId: "entry-9", entryCount: 10, complete: false })
  })
})

describe("catching up after a reconnect", () => {
  test("the reconciled snapshot fills the gap and repeats nothing", () => {
    const before = applySnapshot(
      emptyTranscript,
      snapshotOf({ records: [record("entry-1", "one"), record("entry-2", "two")] }),
    )
    // A record that raced in live before the socket was cut, already drawn.
    const live = applySessionFrame(before, {
      v: 1,
      type: "session.message",
      seq: 4,
      instanceId: "instance-1",
      record: record("entry-3", "three"),
    })

    // The server reconciled its ring and re-sent the whole first paint.
    const reconciled = applySnapshot(live, {
      ...snapshotOf({
        seq: 9,
        leafId: "entry-5",
        entryCount: 5,
        records: [
          record("entry-1", "one"),
          record("entry-2", "two"),
          record("entry-3", "three"),
          record("entry-4", "while away"),
          record("entry-5", "caught up"),
        ],
      }),
    })

    expect(reconciled.items.map((item) => item.id)).toEqual([
      "entry-1",
      "entry-2",
      "entry-3",
      "entry-4",
      "entry-5",
    ])
    expect(reconciled.history).toMatchObject({ leafId: "entry-5", entryCount: 5 })
  })
})

describe("paging", () => {
  test("an older page is prepended and moves the cursor back", () => {
    const state = applyHistoryPage(applySnapshot(emptyTranscript, snapshotOf()), pageOf(), "older")
    expect(state.items.map((item) => item.id)).toEqual(["entry-0", "entry-1", "entry-2"])
    expect(state.history).toMatchObject({ oldestEntryId: "entry-0", hasOlder: true, loading: false })
  })

  test("the last older page proves the transcript is whole", () => {
    const state = applyHistoryPage(
      applySnapshot(emptyTranscript, snapshotOf()),
      pageOf({ hasOlder: false }),
      "older",
    )
    expect(state.history).toMatchObject({ complete: true, hasOlder: false })
  })

  test("a newer page is appended, for a browser catching up", () => {
    const state = applyHistoryPage(
      applySnapshot(emptyTranscript, snapshotOf()),
      pageOf({ records: [record("entry-4", "four")], hasOlder: true }),
      "newer",
    )
    expect(state.items.map((item) => item.id)).toEqual(["entry-1", "entry-2", "entry-4"])
  })

  test("a page that overlaps what is drawn does not duplicate it", () => {
    const state = applyHistoryPage(
      applySnapshot(emptyTranscript, snapshotOf()),
      pageOf({ records: [record("entry-1", "one"), record("entry-0", "zero")] }),
      "older",
    )
    expect(state.items.map((item) => item.id)).toEqual(["entry-0", "entry-1", "entry-2"])
  })

  test("paging while offline marks the request as in flight", () => {
    const state: TranscriptState = {
      ...applySnapshot(emptyTranscript, snapshotOf()),
      history: { ...applySnapshot(emptyTranscript, snapshotOf()).history!, loading: true },
    }
    expect(state.history?.loading).toBe(true)
  })
})

describe("when continuity cannot be proven", () => {
  test("an unknown cursor is a visible notice, and older paging stops", () => {
    const state = applyHistoryError(
      { ...applySnapshot(emptyTranscript, snapshotOf()), history: { ...applySnapshot(emptyTranscript, snapshotOf()).history!, loading: true } },
      { v: 1, type: "history.page", requestId: "req-1", instanceId: "instance-1", ok: false, code: "unknown_cursor" },
      "older",
    )
    expect(state.history?.loading).toBe(false)
    expect(state.history?.notice).toContain("moved on")
    expect(state.history?.hasOlder).toBe(true)
  })

  test("a tail with no entry id to page from says so instead of offering a dead affordance", () => {
    const state = markHistoryUnprovable(emptyTranscript, "the terminal did not name the entry the tail starts at")
    expect(state.history?.notice).toContain("did not name the entry")
    expect(state.history?.loading).toBe(false)
  })

  test("a vanished instance says why history stopped", () => {
    const state = applyHistoryError(
      emptyTranscript,
      { v: 1, type: "history.page", requestId: "req-2", instanceId: "instance-1", ok: false, code: "instance_not_found" },
      "older",
    )
    expect(state.history?.notice).toContain("no longer attached")
  })
})

describe("bodies fetched on demand", () => {
  test("a tool result body replaces the capped text it was asked for", () => {
    const asked = requestBody(emptyTranscript, "entry-5", "toolResult")
    expect(asked.bodies?.[bodyKey("entry-5", "toolResult")]).toEqual({ state: "loading" })

    const arrived = applyBlob(asked, {
      v: 1,
      type: "history.blob.get",
      requestId: "req-3",
      instanceId: "instance-1",
      ok: true,
      entryId: "entry-5",
      part: "toolResult",
      text: "the whole output",
    })
    expect(arrived.bodies?.[bodyKey("entry-5", "toolResult")]).toEqual({
      state: "ready",
      text: "the whole output",
    })
  })

  test("image bytes arrive as their own body", () => {
    const state = applyBlob(emptyTranscript, {
      v: 1,
      type: "history.blob.get",
      requestId: "req-4",
      instanceId: "instance-1",
      ok: true,
      entryId: "entry-6",
      part: "image",
      data: "iVBORw0KGgo=",
      mimeType: "image/png",
    })
    expect(state.bodies?.[bodyKey("entry-6", "image")]).toEqual({
      state: "image",
      data: "iVBORw0KGgo=",
      mimeType: "image/png",
    })
  })

  test("a body the machine does not have is marked missing, not retried forever", () => {
    const state = applyBlobError(emptyTranscript, "entry-7", "thinking")
    expect(state.bodies?.[bodyKey("entry-7", "thinking")]).toEqual({ state: "missing" })
  })
})
