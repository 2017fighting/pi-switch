import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startServer, type ServerOptions, type RunningServer } from "../src/server"
import { openPeer, rawUpgradeRequest, type Peer } from "./helpers"

const TEST_TOKEN = "{{SECRET_k3n8f2q9}}"

interface TestContext {
  server: RunningServer
  peers: Peer[]
  browser(): Promise<Peer>
  extension(overrides?: { instanceId?: string; name?: string }): Promise<Peer>
}

interface TestOptions {
  staleAfterMs?: number
  goneAfterMs?: number
  allowOrigins?: string[]
}

async function createContext(options: TestOptions = {}): Promise<TestContext> {
  const webDistDir = await mkdtemp(join(tmpdir(), "piswitch-web-"))
  await writeFile(join(webDistDir, "index.html"), "<!doctype html><title>PiSwitch test</title>")
  await mkdir(join(webDistDir, "assets"))
  await writeFile(join(webDistDir, "assets", "app.js"), "console.log('pi-switch')")

  const serverOptions: ServerOptions = {
    token: TEST_TOKEN,
    hostname: "127.0.0.1",
    port: 0,
    webDistDir,
    staleAfterMs: options.staleAfterMs ?? 30_000,
    goneAfterMs: options.goneAfterMs ?? 300_000,
    allowOrigins: options.allowOrigins ?? [],
    logLevel: "silent",
  }
  const server = startServer(serverOptions)
  const peers: Peer[] = []

  return {
    server,
    peers,
    async browser() {
      const peer = await openPeer(`ws://127.0.0.1:${server.port}/`, {
        Origin: server.origin,
      })
      peers.push(peer)
      peer.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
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
        name: overrides.name ?? "refactor-wire",
      })
      return peer
    },
  }
}

function withServer(
  name: string,
  options: TestOptions,
  run: (ctx: TestContext) => Promise<void>,
): void {
  test(name, async () => {
    const ctx = await createContext(options)
    try {
      await run(ctx)
    } finally {
      for (const peer of ctx.peers) peer.close()
      await ctx.server.stop()
    }
  })
}

describe("server HTTP surface", () => {
  withServer("health check answers 200 JSON", {}, async ({ server }) => {
    const response = await fetch(`${server.httpUrl}/healthz`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, instances: 0 })
  })

  withServer("serves the built SPA and falls back to index.html", {}, async ({ server }) => {
    const root = await fetch(`${server.httpUrl}/`)
    expect(root.status).toBe(200)
    expect(root.headers.get("content-type")).toContain("text/html")
    expect(await root.text()).toContain("PiSwitch test")

    const fallback = await fetch(`${server.httpUrl}/some/deep/route`)
    expect(fallback.status).toBe(200)
    expect(await fallback.text()).toContain("PiSwitch test")

    const web = await fetch(`${server.httpUrl}/web`)
    expect(web.status).toBe(200)
    expect(await web.text()).toContain("PiSwitch test")

    const asset = await fetch(`${server.httpUrl}/assets/app.js`)
    expect(asset.status).toBe(200)
    expect(await asset.text()).toContain("pi-switch")
  })

  withServer("refuses a bad token before any frame", {}, async ({ server }) => {
    const response = await rawUpgradeRequest(server.port, "/ext", {
      Authorization: "Bearer wrong-token",
    })
    expect(response.startsWith("HTTP/1.1 401")).toBe(true)
  })

  withServer("refuses a mismatched browser Origin before any frame", {}, async ({ server }) => {
    const response = await rawUpgradeRequest(server.port, "/", {
      Origin: "http://evil.example",
    })
    expect(response.startsWith("HTTP/1.1 403")).toBe(true)
  })

  withServer("accepts an explicitly allow-listed Origin", { allowOrigins: ["http://phone.local"] }, async ({ server }) => {
    const response = await rawUpgradeRequest(server.port, "/", {
      Origin: "http://phone.local",
    })
    expect(response.startsWith("HTTP/1.1 101")).toBe(true)
  })

  withServer("closes a protocol mismatch with 4406", {}, async (ctx) => {
    const peer = await openPeer(`ws://127.0.0.1:${ctx.server.port}/ext`, {
      Authorization: `Bearer ${TEST_TOKEN}`,
    })
    ctx.peers.push(peer)
    peer.send({
      v: 1,
      type: "hello",
      role: "extension",
      protocol: { min: 2, max: 2 },
      instanceId: "mismatch-1",
      machine: { id: "machine-1", name: "workstation" },
      cwd: { path: "/home/dev/project", label: "~/project" },
      name: "too-new",
    })
    const closed = await peer.closed
    expect(closed.code).toBe(4406)
    expect(closed.reason).toContain("protocol_unsupported")
  })
})

describe("server wire: the tree", () => {
  withServer("an extension appears in the browser and a socket close removes it", {}, async (ctx) => {
    const browser = await ctx.browser()
    const empty = await browser.waitFor("tree.snapshot")
    expect(empty).toMatchObject({ v: 1, machines: [] })

    const extension = await ctx.extension()
    const joined = await browser.waitFor("instance.joined")
    expect(joined).toMatchObject({
      machine: { id: "machine-1", name: "workstation" },
      instance: {
        instanceId: "instance-1",
        name: "refactor-wire",
        cwd: { path: "/home/dev/project", label: "~/project" },
        state: "live",
      },
    })

    extension.close()
    const left = await browser.waitFor("instance.left")
    expect(left).toMatchObject({ instanceId: "instance-1" })
  })

  withServer("a browser that connects later receives the instance in its snapshot", {}, async (ctx) => {
    const firstBrowser = await ctx.browser()
    await firstBrowser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await firstBrowser.waitFor("instance.joined")

    const browser = await ctx.browser()
    const snapshot = await browser.waitFor("tree.snapshot")
    expect(snapshot).toMatchObject({
      v: 1,
      machines: [
        {
          machine: { id: "machine-1", name: "workstation" },
          cwds: [
            {
              cwd: { path: "/home/dev/project", label: "~/project" },
              instances: [{ instanceId: "instance-1", name: "refactor-wire", state: "live" }],
            },
          ],
        },
      ],
    })
  })

  withServer("a second live claimant for an instance id is refused", {}, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")

    await ctx.extension({ instanceId: "duplicate-instance", name: "first" })
    await browser.waitFor("instance.joined")

    const second = await ctx.extension({ instanceId: "duplicate-instance", name: "second" })
    const rejected = await second.waitFor("hello")
    expect(rejected).toMatchObject({ ok: false, code: "instance_already_live" })
    expect((await second.closed).code).toBe(4409)
  })

  withServer("a session rename becomes an instance.updated delta", {}, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    extension.send({ v: 1, type: "instance.updated", name: "renamed-at-terminal" })
    const updated = await browser.waitFor("instance.updated")
    expect(updated).toMatchObject({ instance: { instanceId: "instance-1", name: "renamed-at-terminal" } })
  })
})

describe("server wire: liveness", () => {
  withServer(
    "missed heartbeats mark an instance stale and then gone",
    { staleAfterMs: 80, goneAfterMs: 80 },
    async (ctx) => {
      const browser = await ctx.browser()
      await browser.waitFor("tree.snapshot")
      const extension = await ctx.extension()
      await browser.waitFor("instance.joined")

      const stale = await browser.waitFor("instance.stale")
      expect(stale).toMatchObject({ instance: { instanceId: "instance-1", state: "stale" } })

      const left = await browser.waitFor("instance.left")
      expect(left).toMatchObject({ instanceId: "instance-1" })
    },
  )

  withServer("a heartbeat keeps an instance live", { staleAfterMs: 150, goneAfterMs: 150 }, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    for (let index = 0; index < 4; index += 1) {
      await Bun.sleep(60)
      extension.send({ v: 1, type: "heartbeat" })
    }

    await Bun.sleep(100)
    expect(browser.messages.some((message) => message.type === "instance.stale")).toBe(false)
  })
})
