import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  CHUNK_FRAME_THRESHOLD_BYTES,
  HISTORY_RING_MAX_BYTES,
  type Envelope,
} from "@piswitch/protocol"
import { startServer, type RunningServer } from "../src/server"
import { openPeer, type Peer } from "./helpers"

const TEST_TOKEN = "{{SECRET_t8r4m6b2}}"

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
        name: "transport",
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

function encodedLength(frame: unknown): number {
  return new TextEncoder().encode(JSON.stringify(frame)).length
}

describe("server wire: frames that outgrow one message", () => {
  withServer("a history page over 256 KiB round-trips through both hops intact", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "history.page",
      requestId: "big-page",
      instanceId: "instance-1",
      limit: 50,
      maxBytes: 262_144,
      branch: "active",
    })
    await extension.waitFor("history.page")

    const body = "h".repeat(90_000)
    const reply = {
      v: 1,
      type: "history.page",
      requestId: "big-page",
      records: [0, 1, 2, 3].map((index) => ({ ...record(`${index}:${body}`, index), entryId: `entry-${index}` })),
      leafId: "entry-3",
      entryCount: 4,
      hasOlder: false,
      truncatedByBytes: false,
    }
    expect(encodedLength(reply)).toBeGreaterThan(CHUNK_FRAME_THRESHOLD_BYTES)

    // The extension writes it, and the browser reads it, as one frame: both
    // helpers chunk on write and reassemble on read.
    extension.send(reply as never)

    const page = await browser.waitFor("history.page")
    expect(page).toMatchObject({ requestId: "big-page", instanceId: "instance-1", leafId: "entry-3" })
    const records = page.records as Array<Record<string, unknown>>
    expect(records).toHaveLength(4)
    expect(JSON.stringify(records[3])).toContain("3:" + body)
  })

  withServer("an instance snapshot over the threshold is reassembled before parsing", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    // Fill the ring just under its byte budget, so the snapshot envelope is the
    // part that pushes the frame over the chunk threshold.
    const emptyBytes = encodedLength(record("", 0))
    const textLength = Math.floor((HISTORY_RING_MAX_BYTES - 64) / 4) - emptyBytes
    const body = "s".repeat(textLength)
    for (let index = 0; index < 4; index += 1) {
      extension.send({ v: 1, type: "session.message", record: record(body, index) })
    }
    await browser.waitFor("session.message")
    await Bun.sleep(50)

    browser.send({ v: 1, type: "history.subscribe", instanceId: "instance-1" })
    const snapshot = await browser.waitFor("instance.snapshot", 5000)

    expect(encodedLength(snapshot)).toBeGreaterThan(CHUNK_FRAME_THRESHOLD_BYTES)
    const records = snapshot.records as Array<Record<string, unknown>>
    expect(records).toHaveLength(4)
    expect(JSON.stringify(records[0])).toContain(body.slice(0, 100))
  })

  withServer("a large page streams to one browser while a second keeps receiving", async (ctx) => {
    const slowPage = await ctx.browser()
    const other = await ctx.browser()
    const extension = await ctx.extension()
    await slowPage.waitFor("instance.joined")
    await other.waitFor("instance.joined")

    slowPage.send({
      v: 1,
      type: "history.page",
      requestId: "streaming-page",
      instanceId: "instance-1",
      limit: 50,
      maxBytes: 262_144,
      branch: "active",
    })
    await extension.waitFor("history.page")

    extension.send({
      v: 1,
      type: "history.page",
      requestId: "streaming-page",
      records: [0, 1, 2, 3].map((index) => ({
        ...record(`${index}:${"p".repeat(90_000)}`, index),
        entryId: `entry-${index}`,
      })),
      leafId: "entry-3",
      entryCount: 4,
      hasOlder: false,
      truncatedByBytes: false,
    } as never)
    extension.send({ v: 1, type: "session.queue", steering: ["keep going"], followUp: [] })

    const queued = await other.waitFor("session.queue", 5000)
    expect(queued).toMatchObject({ instanceId: "instance-1", steering: ["keep going"] })

    const page = await slowPage.waitFor("history.page", 5000)
    expect((page.records as unknown[]).length).toBe(4)
  })

  withServer("a frame over the threshold is chunked on the extension hop too", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    const attachment = "a".repeat(300_000)
    browser.send({
      v: 1,
      type: "cmd.prompt",
      instanceId: "instance-1",
      requestId: "large-prompt",
      text: "look at this",
      expand: true,
      attachments: [{ type: "image", data: attachment, mimeType: "image/png" }],
    })

    const relayed = (await extension.waitFor("cmd.prompt", 5000)) as Envelope & {
      attachments?: Array<{ data: string }>
    }
    expect(relayed.requestId).toBe("large-prompt")
    expect(relayed.attachments?.[0]?.data.length).toBe(attachment.length)
  })
})
