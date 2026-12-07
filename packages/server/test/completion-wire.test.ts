import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startServer, type RunningServer } from "../src/server"
import { openPeer, type Peer } from "./helpers"

const TEST_TOKEN = "{{SECRET_w7m2p4x1}}"

interface TestContext {
  server: RunningServer
  peers: Peer[]
  browser(): Promise<Peer>
  extension(overrides?: { instanceId?: string; name?: string }): Promise<Peer>
}

async function createContext(): Promise<TestContext> {
  const webDistDir = await mkdtemp(join(tmpdir(), "piswitch-completion-"))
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
        name: overrides.name ?? "refactor-wire",
      })
      return peer
    },
  }
}

function withServer(name: string, run: (ctx: TestContext) => Promise<void>): void {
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

function listEvent(overrides: Record<string, unknown> = {}) {
  return {
    v: 1 as const,
    type: "completion.list" as const,
    commands: [
      { name: "skill:deep-research", kind: "skill" as const, description: "Deep research", available: true },
      { name: "login", kind: "builtin" as const, description: "terminal-only", available: false },
    ],
    models: [{ provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" }],
    thinkingLevels: ["off", "low", "high"],
    ...overrides,
  }
}

describe("server wire: the bounded completion lists", () => {
  withServer("an extension's push reaches a subscribed browser stamped with the instance and a seq", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    extension.send(listEvent())
    const pushed = await browser.waitFor("completion.list")
    expect(pushed).toMatchObject({
      v: 1,
      type: "completion.list",
      instanceId: "instance-1",
      commands: listEvent().commands,
      models: listEvent().models,
      thinkingLevels: ["off", "low", "high"],
    })
    expect(typeof pushed.seq).toBe("number")
  })

  withServer("a browser's list request is relayed to the instance without the id, and answered by a push", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({ v: 1, type: "completion.list", instanceId: "instance-1" })
    const relayed = await extension.waitFor("completion.list")
    expect(relayed).toEqual({ v: 1, type: "completion.list" })

    extension.send(listEvent())
    const pushed = await browser.waitFor("completion.list")
    expect(pushed).toMatchObject({ instanceId: "instance-1" })
  })
})

describe("server wire: the `@` query", () => {
  withServer("a query round-trips and the answer goes only to the browser that asked", async (ctx) => {
    const browser = await ctx.browser()
    const other = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({ v: 1, type: "completion.query", instanceId: "instance-1", requestId: "q1", prefix: "src/ma" })
    const query = await extension.waitFor("completion.query")
    expect(query).toEqual({ v: 1, type: "completion.query", requestId: "q1", prefix: "src/ma" })

    extension.send({
      v: 1,
      type: "completion.results",
      requestId: "q1",
      items: [{ path: "src/main.ts", label: "main.ts", isDirectory: false }],
      truncated: false,
    })
    const results = await browser.waitFor("completion.results")
    expect(results).toMatchObject({
      type: "completion.results",
      instanceId: "instance-1",
      requestId: "q1",
      items: [{ path: "src/main.ts", label: "main.ts", isDirectory: false }],
      truncated: false,
    })

    await Bun.sleep(50)
    expect(other.messages.some((message) => message.type === "completion.results")).toBe(false)
  })

  withServer("a query for an instance this server does not hold fails fast", async (ctx) => {
    const browser = await ctx.browser()

    browser.send({ v: 1, type: "completion.query", instanceId: "gone", requestId: "q2", prefix: "" })
    const error = await browser.waitFor("res.error")
    expect(error).toMatchObject({ instanceId: "gone", requestId: "q2", code: "instance_not_found" })
  })
})
