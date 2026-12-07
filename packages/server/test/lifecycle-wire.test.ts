import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startServer, type ServerOptions, type RunningServer } from "../src/server"
import { openPeer, type Peer } from "./helpers"

const TEST_TOKEN = "{{SECRET_l7c4y2p8}}"

interface TestContext {
  server: RunningServer
  peers: Peer[]
  browser(): Promise<Peer>
  extension(): Promise<Peer>
}

async function createContext(): Promise<TestContext> {
  const webDistDir = await mkdtemp(join(tmpdir(), "piswitch-web-"))
  await writeFile(join(webDistDir, "index.html"), "<!doctype html><title>PiSwitch test</title>")
  await mkdir(join(webDistDir, "assets"))

  const serverOptions: ServerOptions = {
    token: TEST_TOKEN,
    hostname: "127.0.0.1",
    port: 0,
    webDistDir,
    staleAfterMs: 30_000,
    goneAfterMs: 300_000,
    logLevel: "silent",
  }
  const server = startServer(serverOptions)
  const peers: Peer[] = []

  return {
    server,
    peers,
    async browser() {
      const peer = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
      peers.push(peer)
      peer.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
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

describe("server wire: the session lifecycle", () => {
  withServer("a lifecycle command reaches the extension without the instance id, and its outcome comes back", async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({ v: 1, type: "cmd.session", instanceId: "instance-1", requestId: "new-1", action: "new" })

    const command = await extension.waitFor("cmd.session")
    expect(command).toEqual({ v: 1, type: "cmd.session", requestId: "new-1", action: "new" })
    expect(command.instanceId).toBeUndefined()

    extension.send({ v: 1, type: "res.session", requestId: "new-1", ok: true, action: "new", cancelled: false })
    expect(await browser.waitFor("res.session")).toEqual({
      v: 1,
      type: "res.session",
      instanceId: "instance-1",
      requestId: "new-1",
      ok: true,
      action: "new",
      cancelled: false,
    })
  })

  withServer("the target a command names survives the relay unchanged", async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "cmd.session",
      instanceId: "instance-1",
      requestId: "resume-1",
      action: "resume",
      sessionPath: "/sessions/one.jsonl",
    })
    browser.send({
      v: 1,
      type: "cmd.session",
      instanceId: "instance-1",
      requestId: "clone-1",
      action: "clone",
      entryId: "entry-4",
    })

    expect(await extension.waitFor("cmd.session")).toMatchObject({
      requestId: "resume-1",
      action: "resume",
      sessionPath: "/sessions/one.jsonl",
    })
    expect(await extension.waitFor("cmd.session")).toMatchObject({
      requestId: "clone-1",
      action: "clone",
      entryId: "entry-4",
    })
  })

  withServer("every one of the seven actions crosses both hops", async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    const actions: Array<{ action: string; target?: { sessionPath?: string; entryId?: string } }> = [
      { action: "new" },
      { action: "resume", target: { sessionPath: "/sessions/one.jsonl" } },
      { action: "tree", target: { entryId: "entry-4" } },
      { action: "fork", target: { entryId: "entry-4" } },
      { action: "clone", target: { entryId: "entry-4" } },
      { action: "reload" },
      { action: "quit" },
    ]

    for (const { action, target } of actions) {
      const requestId = `${action}-1`
      browser.send({
        v: 1,
        type: "cmd.session",
        instanceId: "instance-1",
        requestId,
        action,
        ...(target ?? {}),
      } as never)

      expect(await extension.waitFor("cmd.session")).toMatchObject({ requestId, action, ...(target ?? {}) })

      extension.send({ v: 1, type: "res.session", requestId, ok: true, action, cancelled: false } as never)
      expect(await browser.waitFor("res.session")).toMatchObject({
        instanceId: "instance-1",
        requestId,
        action,
        cancelled: false,
      })
    }
  })

  withServer("a lifecycle command to a vanished instance fails fast", async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")

    browser.send({ v: 1, type: "cmd.session", instanceId: "gone-instance", requestId: "quit-1", action: "quit" })

    expect(await browser.waitFor("res.error")).toEqual({
      v: 1,
      type: "res.error",
      instanceId: "gone-instance",
      requestId: "quit-1",
      code: "instance_not_found",
    })
  })

  withServer("a lifecycle action this version does not define is dropped, not relayed", async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({ v: 1, type: "cmd.session", instanceId: "instance-1", requestId: "reboot-1", action: "reboot" })
    await Bun.sleep(50)

    expect(extension.messages.some((message) => message.type === "cmd.session")).toBe(false)
    expect(browser.messages.some((message) => message.type === "res.session")).toBe(false)
  })

  withServer("an outcome is only delivered to the browser that asked", async (ctx) => {
    const asker = await ctx.browser()
    await asker.waitFor("tree.snapshot")
    const observer = await ctx.browser()
    await observer.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await asker.waitFor("instance.joined")
    await observer.waitFor("instance.joined")

    asker.send({ v: 1, type: "cmd.session", instanceId: "instance-1", requestId: "tree-1", action: "tree", entryId: "entry-4" })
    await extension.waitFor("cmd.session")
    extension.send({ v: 1, type: "res.session", requestId: "tree-1", ok: true, action: "tree", cancelled: false })

    expect(await asker.waitFor("res.session")).toMatchObject({ instanceId: "instance-1", requestId: "tree-1" })
    await Bun.sleep(50)
    expect(observer.messages.some((message) => message.type === "res.session")).toBe(false)
  })
})

describe("server wire: the picker relays", () => {
  withServer("the session list is relayed to the machine and comes back stamped", async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({ v: 1, type: "cmd.session_list", instanceId: "instance-1", requestId: "list-1" })
    expect(await extension.waitFor("cmd.session_list")).toEqual({
      v: 1,
      type: "cmd.session_list",
      requestId: "list-1",
    })

    extension.send({
      v: 1,
      type: "res.session_list",
      requestId: "list-1",
      sessions: [
        {
          path: "/sessions/one.jsonl",
          name: null,
          firstMessage: "Make the frames flat",
          modifiedAt: 1_700_000_000_000,
          messageCount: 12,
        },
      ],
    })

    expect(await browser.waitFor("res.session_list")).toMatchObject({
      v: 1,
      type: "res.session_list",
      instanceId: "instance-1",
      requestId: "list-1",
    })
  })

  withServer("the session tree is relayed to the machine and comes back stamped", async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({ v: 1, type: "cmd.session_tree", instanceId: "instance-1", requestId: "tree-1" })
    expect(await extension.waitFor("cmd.session_tree")).toEqual({
      v: 1,
      type: "cmd.session_tree",
      requestId: "tree-1",
    })

    extension.send({
      v: 1,
      type: "res.session_tree",
      requestId: "tree-1",
      leafId: "entry-2",
      entries: [
        {
          entryId: "entry-2",
          parentId: null,
          kind: "message",
          role: "user",
          depth: 0,
          preview: "Make the frames flat",
          at: 1_700_000_000_000,
        },
      ],
    })

    expect(await browser.waitFor("res.session_tree")).toMatchObject({
      instanceId: "instance-1",
      leafId: "entry-2",
    })
  })

  withServer("a picker request to a vanished instance fails fast", async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")

    browser.send({ v: 1, type: "cmd.session_tree", instanceId: "gone-instance", requestId: "tree-gone" })

    expect(await browser.waitFor("res.error")).toEqual({
      v: 1,
      type: "res.error",
      instanceId: "gone-instance",
      requestId: "tree-gone",
      code: "instance_not_found",
    })
  })
})
