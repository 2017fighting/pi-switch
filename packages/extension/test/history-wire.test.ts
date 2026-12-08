import { afterEach, describe, expect, test } from "bun:test"
import type { Envelope } from "@piswitch/protocol"
import { ChunkAssembler, readIncoming } from "@piswitch/protocol"
import { startServer, type RunningServer } from "@piswitch/server"
import { openPeer, type Peer } from "../../server/test/helpers"
import { ExtensionConnection } from "../src/connection"
import { HistoryBridge, headEvent, type SessionEntryLike, type SessionReader } from "../src/history"

const TOKEN = "{{SECRET_w4k8d2n5}}"

const OVERSIZED = 1_400_000

let server: RunningServer | undefined
let browser: Peer | undefined
let connection: ExtensionConnection | undefined

afterEach(async () => {
  browser?.close()
  browser = undefined
  connection?.close("test_done")
  connection = undefined
  await server?.stop()
  server = undefined
})

async function waitUntil(condition: () => boolean, description: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`)
    await Bun.sleep(5)
  }
}

/** A session with 120 small turns and one tool result no page should carry. */
function scriptedSession(): SessionEntryLike[] {
  const entries: SessionEntryLike[] = []
  for (let index = 0; index < 120; index += 1) {
    entries.push({
      type: "message",
      id: `u${index}`,
      parentId: entries[entries.length - 1]?.id ?? null,
      timestamp: "2024-12-03T14:00:00.000Z",
      message: { role: "user", content: `question ${index}`, timestamp: index },
    })
    entries.push({
      type: "message",
      id: `a${index}`,
      parentId: `u${index}`,
      timestamp: "2024-12-03T14:00:01.000Z",
      message: {
        role: "assistant",
        content: [{ type: "text", text: `answer ${index}` }],
        timestamp: index,
      },
    })
  }
  entries.push({
    type: "message",
    id: "big",
    parentId: entries[entries.length - 1]?.id ?? null,
    timestamp: "2024-12-03T14:01:00.000Z",
    message: {
      role: "toolResult",
      toolCallId: "call-big",
      toolName: "bash",
      isError: false,
      content: [{ type: "text", text: "z".repeat(OVERSIZED) }],
      timestamp: 1,
    },
  })
  entries.push({
    type: "message",
    id: "img",
    parentId: "big",
    timestamp: "2024-12-03T14:02:00.000Z",
    message: {
      role: "user",
      content: [
        { type: "text", text: "look" },
        { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
      ],
      timestamp: 2,
    },
  })
  return entries
}

function readerOf(entries: SessionEntryLike[]): SessionReader {
  return {
    getSessionId: () => "session-1",
    getLeafId: () => entries[entries.length - 1]?.id ?? null,
    getEntryCount: () => entries.length,
    getBranch: () => entries,
    getEntry: (id) => entries.find((entry) => entry.id === id),
  }
}

/** A real server, a real browser socket, and the real extension classes over a scripted session. */
async function wire(session: SessionReader): Promise<{ ask: (frame: Envelope) => Promise<Envelope> }> {
  server = startServer({ token: TOKEN, hostname: "127.0.0.1", port: 0, logLevel: "silent" })

  browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
  const received: Envelope[] = []
  const assembler = new ChunkAssembler()
  browser.socket.addEventListener("message", (event: MessageEvent) => {
    if (typeof event.data !== "string") return
    const read = readIncoming(event.data, assembler)
    if (read === null || !read.ok) return
    received.push(read.frame)
  })
  browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
  await browser.waitFor("tree.snapshot")

  const bridge = new HistoryBridge({ read: () => session, send: (reply) => connection?.reply(reply) })
  const established = new ExtensionConnection({
    server: `ws://127.0.0.1:${server.port}`,
    token: TOKEN,
    hello: {
      instanceId: "history-instance",
      machine: { id: "machine-1", name: "workstation" },
      cwd: { path: "/home/dev/project", label: "~/project" },
      name: "refactor-wire",
    },
    onOpen: () => established.sendEvent(headEvent(session)),
    onRequest: (frame) => bridge.handleFrame(frame),
  })
  connection = established
  established.start()
  await browser.waitFor("instance.joined")

  let counter = 0
  const ask = async (frame: Envelope): Promise<Envelope> => {
    counter += 1
    const requestId = `req-${counter}`
    browser!.send({ ...frame, requestId } as never)
    await waitUntil(() => received.some((message) => message.requestId === requestId), `${frame.type} ${requestId}`)
    return received.find((message) => message.requestId === requestId) as Envelope
  }

  return { ask }
}

describe("history across the wire seam", () => {
  test("the snapshot paints from the ring the server holds, with no round-trip", async () => {
    const session = readerOf(scriptedSession())
    await wire(session)

    browser!.send({ v: 1, type: "history.subscribe", instanceId: "history-instance" })
    const snapshot = await browser!.waitFor("instance.snapshot")

    expect(snapshot).toMatchObject({
      instanceId: "history-instance",
      sessionId: "session-1",
      leafId: "img",
      entryCount: 242,
      complete: false,
      records: [],
    })
  })

  test("an oversized entry round-trips by id without loading with the transcript", async () => {
    const session = readerOf(scriptedSession())
    const { ask } = await wire(session)

    const page = await ask({
      v: 1,
      type: "history.page",
      instanceId: "history-instance",
      limit: 50,
      maxBytes: 262_144,
      branch: "active",
    })
    expect(page.ok).toBeUndefined()
    const records = page.records as Array<Record<string, unknown>>
    expect(records).toHaveLength(50)
    expect(records[records.length - 1].entryId).toBe("img")
    // The 1.4 MB body never travels with a page: only its capped head does.
    expect(new TextEncoder().encode(JSON.stringify(page)).length).toBeLessThan(262_144)
    expect(JSON.stringify(page)).not.toContain("z".repeat(5000))

    const body = await ask({
      v: 1,
      type: "history.blob.get",
      instanceId: "history-instance",
      entryId: "big",
      part: "toolResult",
    })
    expect(body.ok).toBe(true)
    expect((body.text as string).length).toBe(OVERSIZED)
  })

  test("paging backward and forward by entry id lands on the same records", async () => {
    const session = readerOf(scriptedSession())
    const { ask } = await wire(session)

    const older = await ask({
      v: 1,
      type: "history.page",
      instanceId: "history-instance",
      beforeEntryId: "u100",
      limit: 4,
      maxBytes: 262_144,
      branch: "active",
    })
    expect((older.records as Array<Record<string, unknown>>).map((record) => record.entryId)).toEqual([
      "u98",
      "a98",
      "u99",
      "a99",
    ])
    expect(older.hasOlder).toBe(true)

    const forward = await ask({
      v: 1,
      type: "history.page",
      instanceId: "history-instance",
      afterEntryId: "a99",
      limit: 4,
      maxBytes: 262_144,
      branch: "active",
    })
    expect((forward.records as Array<Record<string, unknown>>).map((record) => record.entryId)).toEqual([
      "u100",
      "a100",
      "u101",
      "a101",
    ])
  })

  test("a cursor the session never had is answered as such, never as the newest page", async () => {
    const session = readerOf(scriptedSession())
    const { ask } = await wire(session)

    const answer = await ask({
      v: 1,
      type: "history.page",
      instanceId: "history-instance",
      beforeEntryId: "entry-that-never-existed",
      limit: 50,
      maxBytes: 262_144,
      branch: "active",
    })
    expect(answer).toMatchObject({ ok: false, code: "unknown_cursor", instanceId: "history-instance" })
    expect(answer.records).toBeUndefined()
  })

  test("a body the session does not hold is an explicit not_found", async () => {
    const session = readerOf(scriptedSession())
    const { ask } = await wire(session)

    const answer = await ask({
      v: 1,
      type: "history.blob.get",
      instanceId: "history-instance",
      entryId: "entry-that-never-existed",
      part: "thinking",
    })
    expect(answer).toMatchObject({ ok: false, code: "not_found" })
  })
})
