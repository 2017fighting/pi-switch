import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startServer, type RunningServer } from "../src/server"
import { openPeer, type Peer } from "./helpers"

const TEST_TOKEN = "{{SECRET_p6x9t4r2}}"

interface Context {
  server: RunningServer
  peers: Peer[]
  browser(): Promise<Peer>
  extension(overrides?: { instanceId?: string }): Promise<Peer>
}

async function createContext(): Promise<Context> {
  const webDistDir = await mkdtemp(join(tmpdir(), "piswitch-presence-"))
  await writeFile(join(webDistDir, "index.html"), "<!doctype html><title>PiSwitch test</title>")
  await mkdir(join(webDistDir, "assets"))

  const server = startServer({
    token: TEST_TOKEN,
    hostname: "127.0.0.1",
    port: 0,
    webDistDir,
    staleAfterMs: 30_000,
    goneAfterMs: 300_000,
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
    async extension(overrides = {}) {
      const peer = await openPeer(`ws://127.0.0.1:${server.port}/ext`, {
        Authorization: `Bearer ${TEST_TOKEN}`,
      })
      peers.push(peer)
      peer.send({
        v: 1,
        type: "hello",
        role: "extension",
        protocol: { min: 1, max: 1 },
        instanceId: overrides.instanceId ?? "instance-1",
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

function subscribe(peer: Peer, instanceId = "instance-1"): void {
  peer.send({ v: 1, type: "history.subscribe", instanceId })
}

/**
 * The count the machine is told, waiting past any earlier announcement: a join
 * announces the count it finds, so a test asks for the value it is proving.
 */
async function waitForCount(peer: Peer, remoteClients: number): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 2000
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error(`timed out waiting for ${remoteClients} web clients`)
    const frame = (await peer.waitFor("presence.updated", remaining)) as Record<string, unknown>
    if (frame.remoteClients === remoteClients) return frame
  }
}

describe("server wire: presence", () => {
  withServer("a browser watching an instance is counted and the count reaches the machine", async (ctx) => {
    const extension = await ctx.extension()
    const browser = await ctx.browser()

    subscribe(browser)
    expect(await waitForCount(extension, 1)).toEqual({ v: 1, type: "presence.updated", remoteClients: 1 })
  })

  withServer("two browsers watching the same instance are two, and the last one leaving is zero", async (ctx) => {
    const extension = await ctx.extension()
    const first = await ctx.browser()
    const second = await ctx.browser()

    subscribe(first)
    expect(await waitForCount(extension, 1)).toMatchObject({ remoteClients: 1 })

    subscribe(second)
    expect(await waitForCount(extension, 2)).toMatchObject({ remoteClients: 2 })

    second.close()
    expect(await waitForCount(extension, 1)).toMatchObject({ remoteClients: 1 })

    first.close()
    expect(await waitForCount(extension, 0)).toMatchObject({ remoteClients: 0 })
  })

  withServer("a browser switching to another instance stops counting for the first", async (ctx) => {
    const extension = await ctx.extension()
    const other = await ctx.extension({ instanceId: "instance-2" })
    const browser = await ctx.browser()

    subscribe(browser)
    expect(await waitForCount(extension, 1)).toMatchObject({ remoteClients: 1 })

    subscribe(browser, "instance-2")
    expect(await waitForCount(extension, 0)).toMatchObject({ remoteClients: 0 })
    expect(await waitForCount(other, 1)).toMatchObject({ remoteClients: 1 })
  })

  withServer("a machine that joins a browser already watching learns the count at once", async (ctx) => {
    const browser = await ctx.browser()

    // The browser subscribes before the extension exists: nothing to tell yet.
    subscribe(browser, "instance-1")
    const extension = await ctx.extension()

    expect(await waitForCount(extension, 1)).toMatchObject({ remoteClients: 1 })
  })

  withServer("a browser watching another instance is not counted", async (ctx) => {
    const extension = await ctx.extension()
    await ctx.extension({ instanceId: "instance-2" })
    const browser = await ctx.browser()

    subscribe(browser, "instance-2")
    await Bun.sleep(50)
    const counts = extension.messages
      .filter((message) => message.type === "presence.updated")
      .map((message) => message.remoteClients)
    expect(counts.every((count) => count === 0)).toBe(true)
  })
})
