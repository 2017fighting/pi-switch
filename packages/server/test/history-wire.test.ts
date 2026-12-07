import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HISTORY_RING_MAX_BYTES, HISTORY_RING_MAX_RECORDS, type Envelope } from "@piswitch/protocol"
import { startServer, type RunningServer } from "../src/server"
import { openPeer, type Peer } from "./helpers"

const TEST_TOKEN = "{{SECRET_h7p2c5v1}}"

interface Context {
  server: RunningServer
  peers: Peer[]
  browser(): Promise<Peer>
  extension(): Promise<Peer>
}

async function createContext(): Promise<Context> {
  const webDistDir = await mkdtemp(join(tmpdir(), "piswitch-web-"))
  await writeFile(join(webDistDir, "index.html"), "<!doctype html><title>PiSwitch test</title>")
  await mkdir(join(webDistDir, "assets"))
  await writeFile(join(webDistDir, "assets", "app.js"), "console.log('pi-switch')")

  const server = startServer({
    token: TEST_TOKEN,
    hostname: "127.0.0.1",
    port: 0,
    webDistDir,
    logLevel: "silent",
  })
  const peers: Peer[] = []

  return {
    server,
    peers,
    async browser() {
      const peer = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
      peers.push(peer)
      peer.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
      await peer.waitFor("tree.snapshot")
      return peer
    },
    async extension() {
      const peer = await openPeer(`ws://127.0.0.1:${server.port}/ext`, {
        Authorization: `Bearer ${TEST_TOKEN}`,
      })
      peers.push(peer)
      peer.send({
        v: 1,
        type: "hello",
        role: "extension",
        protocol: { min: 1, max: 1 },
        instanceId: "instance-1",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "refactor-wire",
      })
      return peer
    },
  }
}

function withServer(name: string, run: (ctx: Context) => Promise<void>): void {
  test(name, async () => {
    const ctx = await createContext()
    try {
      await run(ctx)
    } finally {
      for (const peer of ctx.peers) peer.close()
      await ctx.server.stop()
    }
  })
}

function record(text: string, sequence: number): Record<string, unknown> {
  return {
    kind: "message",
    role: "assistant",
    at: 1_700_000_000_000 + sequence,
    blocks: [{ type: "text", text }],
  }
}

/** Tell the browser to paint one instance, and return the snapshot it gets. */
async function snapshotOf(browser: Peer, instanceId = "instance-1"): Promise<Envelope> {
  browser.send({ v: 1, type: "history.subscribe", instanceId })
  return browser.waitFor("instance.snapshot")
}

function sizeOf(records: unknown[]): number {
  return new TextEncoder().encode(JSON.stringify(records)).length
}

describe("server wire: first paint from the ring", () => {
  withServer("the snapshot carries the session identity the extension announced", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    extension.send({
      v: 1,
      type: "session.head",
      sessionId: "session-1",
      leafId: "entry-2",
      entryCount: 12,
    })
    extension.send({ v: 1, type: "session.message", record: record("reading it", 1) })
    extension.send({ v: 1, type: "session.entry_id", entryId: "entry-1" })
    extension.send({ v: 1, type: "session.message", record: record("done", 2) })
    extension.send({ v: 1, type: "session.entry_id", entryId: "entry-2" })

    await browser.waitFor("session.head")
    const snapshot = await snapshotOf(browser)

    expect(snapshot).toMatchObject({
      v: 1,
      type: "instance.snapshot",
      instanceId: "instance-1",
      sessionId: "session-1",
      leafId: "entry-2",
      entryCount: 12,
      complete: true,
      oldestEntryId: "entry-1",
    })
    const records = snapshot.records as Array<Record<string, unknown>>
    expect(records.map((entry) => entry.entryId)).toEqual(["entry-1", "entry-2"])
  })

  withServer("a snapshot for an instance the server does not hold is not sent", async (ctx) => {
    const browser = await ctx.browser()
    browser.send({ v: 1, type: "history.subscribe", instanceId: "instance-never-existed" })
    await Bun.sleep(50)

    expect(browser.messages.some((message) => message.type === "instance.snapshot")).toBe(false)
  })

  withServer("the ring is bounded by count first", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    for (let index = 0; index < 60; index += 1) {
      extension.send({ v: 1, type: "session.message", record: record(`m${index}`, index) })
    }
    extension.send({ v: 1, type: "session.head", sessionId: "session-1", leafId: null, entryCount: 60 })
    await browser.waitFor("session.head")

    const snapshot = await snapshotOf(browser)
    const records = snapshot.records as Array<Record<string, unknown>>
    expect(records).toHaveLength(HISTORY_RING_MAX_RECORDS)
    expect(JSON.stringify(records[records.length - 1])).toContain("m59")
    expect(snapshot.complete).toBe(false)
  })

  withServer("the ring is bounded by bytes too, and keeps the newest records", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    const body = "x".repeat(10_000)
    for (let index = 0; index < 60; index += 1) {
      extension.send({ v: 1, type: "session.message", record: record(`${index}:${body}`, index) })
    }
    extension.send({ v: 1, type: "session.head", sessionId: "session-1", leafId: null, entryCount: 60 })
    await browser.waitFor("session.head")

    const snapshot = await snapshotOf(browser)
    const records = snapshot.records as Array<Record<string, unknown>>
    expect(records.length).toBeLessThan(HISTORY_RING_MAX_RECORDS)
    expect(sizeOf(records)).toBeLessThanOrEqual(HISTORY_RING_MAX_BYTES)
    expect(JSON.stringify(records[records.length - 1])).toContain("59:")
    expect(snapshot.complete).toBe(false)
  })
})

describe("server wire: paging through the machine", () => {
  withServer("a browser's page is relayed to the extension and the answer comes back stamped", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "history.page",
      requestId: "req-1",
      instanceId: "instance-1",
      beforeEntryId: "entry-9",
      limit: 50,
      maxBytes: 262_144,
      branch: "active",
    })

    const relayed = await extension.waitFor("history.page")
    expect(relayed).toMatchObject({
      requestId: "req-1",
      instanceId: "instance-1",
      beforeEntryId: "entry-9",
      limit: 50,
      branch: "active",
    })

    extension.send({
      v: 1,
      type: "history.page",
      requestId: "req-1",
      leafId: "entry-9",
      entryCount: 20,
      hasOlder: true,
      truncatedByBytes: false,
      records: [{ ...record("older", 1), entryId: "entry-8" }],
    })

    const page = await browser.waitFor("history.page")
    expect(page).toMatchObject({
      requestId: "req-1",
      instanceId: "instance-1",
      hasOlder: true,
      truncatedByBytes: false,
    })
    expect((page.records as Array<Record<string, unknown>>)[0].entryId).toBe("entry-8")
  })

  withServer("an unknown cursor reaches the browser as an explicit error", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "history.page",
      requestId: "req-2",
      instanceId: "instance-1",
      beforeEntryId: "entry-never-existed",
      limit: 50,
      maxBytes: 262_144,
      branch: "active",
    })
    await extension.waitFor("history.page")

    extension.send({ v: 1, type: "history.page", requestId: "req-2", ok: false, code: "unknown_cursor" })

    const error = await browser.waitFor("history.page")
    expect(error).toMatchObject({ requestId: "req-2", instanceId: "instance-1", ok: false, code: "unknown_cursor" })
  })

  withServer("a body is fetched by entry id through the same relay", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "history.blob.get",
      requestId: "req-3",
      instanceId: "instance-1",
      entryId: "entry-8",
      part: "toolResult",
    })
    await extension.waitFor("history.blob.get")

    extension.send({
      v: 1,
      type: "history.blob.get",
      requestId: "req-3",
      ok: true,
      entryId: "entry-8",
      part: "toolResult",
      text: "the whole 1.4 MB of it",
    })

    const body = await browser.waitFor("history.blob.get")
    expect(body).toMatchObject({ requestId: "req-3", instanceId: "instance-1", ok: true, entryId: "entry-8" })
  })

  withServer("a request aimed at a vanished instance fails fast instead of waiting", async (ctx) => {
    const browser = await ctx.browser()

    browser.send({
      v: 1,
      type: "history.page",
      requestId: "req-4",
      instanceId: "instance-never-existed",
      limit: 50,
      maxBytes: 262_144,
      branch: "active",
    })

    const error = await browser.waitFor("history.page")
    expect(error).toMatchObject({ requestId: "req-4", ok: false, code: "instance_not_found" })
  })

  withServer("an answer nothing asked for is dropped rather than fanned out", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    extension.send({
      v: 1,
      type: "history.page",
      requestId: "req-orphan",
      leafId: null,
      entryCount: 0,
      hasOlder: false,
      truncatedByBytes: false,
      records: [],
    })
    await Bun.sleep(50)

    expect(browser.messages.some((message) => message.type === "history.page")).toBe(false)
  })
})
