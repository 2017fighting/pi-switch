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
  const webDistDir = await mkdtemp(join(tmpdir(), "piswitch-plugin-"))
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

const askedWhileAway = {
  interactionId: "interaction-2",
  kind: "my-plugin:confirm",
  version: 1,
  payload: { message: "Asked while the socket was down" },
}

const openRequest = {
  interactionId: "interaction-1",
  kind: "my-plugin:confirm",
  version: 1,
  payload: { message: "Deploy to production?", nested: { dryRun: false } },
}

describe("server wire: the opaque plugin relay", () => {
  withServer("an extension's plugin event reaches a subscribed browser stamped with the instance and a seq", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    extension.send({ v: 1, type: "plugin.interaction.request", payload: openRequest })
    const pushed = await browser.waitFor("plugin.interaction.request")

    expect(pushed).toMatchObject({
      v: 1,
      type: "plugin.interaction.request",
      instanceId: "instance-1",
      payload: openRequest,
    })
    expect(typeof pushed.seq).toBe("number")
  })

  withServer("a capability this server has never heard of crosses untouched", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    const payload = { text: "compiled", ms: 12, tags: ["build", "ok"] }
    extension.send({ v: 1, type: "plugin.notify.shown", payload })
    const pushed = await browser.waitFor("plugin.notify.shown")

    expect(pushed).toMatchObject({ type: "plugin.notify.shown", instanceId: "instance-1", payload })
  })

  withServer("a browser's answer is relayed to the owning extension only, without the instance id", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    const other = await ctx.extension({ instanceId: "instance-2", name: "the-other-one" })
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "plugin.interaction.answer",
      instanceId: "instance-1",
      payload: { interactionId: "interaction-1", requestId: "attempt-1", answer: "yes" },
    })
    const relayed = await extension.waitFor("plugin.interaction.answer")

    expect(relayed).toEqual({
      v: 1,
      type: "plugin.interaction.answer",
      payload: { interactionId: "interaction-1", requestId: "attempt-1", answer: "yes" },
    })
    await Bun.sleep(25)
    // Presence is per instance, so the neighbour legitimately hears its own count.
    expect(other.messages.filter((message) => message.type.startsWith("plugin."))).toEqual([])
  })

  withServer("an answer for an instance this server does not hold fails fast", async (ctx) => {
    const browser = await ctx.browser()

    browser.send({
      v: 1,
      type: "plugin.interaction.answer",
      instanceId: "ghost",
      payload: { interactionId: "interaction-1", requestId: "attempt-9", answer: "yes" },
    })
    const failure = await browser.waitFor("res.error")

    expect(failure).toMatchObject({
      v: 1,
      type: "res.error",
      instanceId: "ghost",
      requestId: "attempt-9",
      code: "instance_not_found",
    })
  })

  withServer("listPending is answered by the extension's cache and routed back to the asking browser", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    const other = await ctx.extension({ instanceId: "instance-2", name: "the-other-one" })
    await browser.waitFor("instance.joined")

    browser.send({ v: 1, type: "plugin.listPending", instanceId: "instance-1", requestId: "pending-1" })
    const relayed = await extension.waitFor("plugin.listPending")
    expect(relayed).toEqual({ v: 1, type: "plugin.listPending", requestId: "pending-1" })
    await Bun.sleep(25)
    expect(other.messages.filter((message) => message.type.startsWith("plugin."))).toEqual([])

    extension.send({
      v: 1,
      type: "plugin.listPending",
      requestId: "pending-1",
      ok: true,
      requests: [openRequest],
    })
    const reply = await browser.waitFor("plugin.listPending")

    expect(reply).toMatchObject({
      v: 1,
      type: "plugin.listPending",
      instanceId: "instance-1",
      requestId: "pending-1",
      ok: true,
      requests: [openRequest],
    })
  })

  withServer("listPending for a vanished instance fails fast with instance_not_found", async (ctx) => {
    const browser = await ctx.browser()

    browser.send({ v: 1, type: "plugin.listPending", instanceId: "ghost", requestId: "pending-2" })
    const failure = await browser.waitFor("plugin.listPending")

    expect(failure).toMatchObject({
      v: 1,
      type: "plugin.listPending",
      instanceId: "ghost",
      requestId: "pending-2",
      ok: false,
      code: "instance_not_found",
    })
  })
})

describe("server wire: an instance says whether it holds a question", () => {
  withServer("the tree entry flips when the first question opens and the last one closes", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()

    const joined = await browser.waitFor("instance.joined")
    expect(joined).toMatchObject({ instance: { hasPendingInteraction: false } })

    extension.send({ v: 1, type: "plugin.interaction.request", payload: openRequest })
    expect(await browser.waitFor("instance.updated")).toMatchObject({
      instance: { instanceId: "instance-1", hasPendingInteraction: true },
    })

    // A second question changes nothing the tree draws, so it is not repainted.
    extension.send({ v: 1, type: "plugin.interaction.request", payload: askedWhileAway })
    await browser.waitFor("plugin.interaction.request")
    await browser.waitFor("plugin.interaction.request")

    extension.send({
      v: 1,
      type: "plugin.interaction.closed",
      payload: { interactionId: "interaction-1", resolution: "answered", source: "local" },
    })
    await Bun.sleep(25)
    expect(browser.messages.some((message) => message.type === "instance.updated")).toBe(false)

    extension.send({
      v: 1,
      type: "plugin.interaction.closed",
      payload: { interactionId: "interaction-2", resolution: "answered", source: "local" },
    })
    expect(await browser.waitFor("instance.updated")).toMatchObject({
      instance: { hasPendingInteraction: false },
    })
  })
})

describe("server wire: the open set survives a reconnect", () => {
  withServer("a question opened while the socket was down is handed to the browser on reattach", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    // A question asked before the drop is in the machine's cache and the server's set.
    extension.send({ v: 1, type: "plugin.interaction.request", payload: openRequest })
    await browser.waitFor("plugin.interaction.request")

    extension.drop()
    // Asked while the socket was down: the browser never saw it.
    const returning = await ctx.extension()
    const ask = await returning.waitFor("plugin.listPending")
    returning.send({
      v: 1,
      type: "plugin.listPending",
      requestId: String(ask.requestId),
      ok: true,
      requests: [openRequest, askedWhileAway],
    })

    const corrected = await browser.waitFor("plugin.interaction.pending")
    expect(corrected).toMatchObject({
      type: "plugin.interaction.pending",
      instanceId: "instance-1",
      payload: { requests: [openRequest, askedWhileAway] },
    })
    expect(typeof corrected.seq).toBe("number")
  })

  withServer("a question asked while the socket was down is answerable after reconnecting", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    extension.drop()
    const returning = await ctx.extension()
    const ask = await returning.waitFor("plugin.listPending")
    returning.send({
      v: 1,
      type: "plugin.listPending",
      requestId: String(ask.requestId),
      ok: true,
      requests: [askedWhileAway],
    })
    await browser.waitFor("plugin.interaction.pending")

    // The card the browser was just handed answers on the machine's new socket.
    const answer = {
      interactionId: askedWhileAway.interactionId,
      requestId: "attempt-1",
      answer: "yes",
    }
    browser.send({ v: 1, type: "plugin.interaction.answer", instanceId: "instance-1", payload: answer })
    expect(await returning.waitFor("plugin.interaction.answer")).toEqual({
      v: 1,
      type: "plugin.interaction.answer",
      payload: answer,
    })
  })

  withServer("a question answered elsewhere during the gap is dropped from the browser's cards", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    extension.send({ v: 1, type: "plugin.interaction.request", payload: openRequest })
    extension.send({ v: 1, type: "plugin.interaction.request", payload: askedWhileAway })
    await browser.waitFor("plugin.interaction.request")
    await browser.waitFor("plugin.interaction.request")

    extension.drop()
    // The human answered one at the terminal meanwhile: the machine's cache
    // no longer holds it, and its `closed` frame went nowhere.
    const returning = await ctx.extension()
    const ask = await returning.waitFor("plugin.listPending")
    returning.send({
      v: 1,
      type: "plugin.listPending",
      requestId: String(ask.requestId),
      ok: true,
      requests: [askedWhileAway],
    })

    const corrected = await browser.waitFor("plugin.interaction.pending")
    expect(corrected).toMatchObject({ payload: { requests: [askedWhileAway] } })
  })

  withServer("nothing changed during the gap means no correction is broadcast", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    extension.send({ v: 1, type: "plugin.interaction.request", payload: openRequest })
    await browser.waitFor("plugin.interaction.request")

    extension.drop()
    const returning = await ctx.extension()
    const ask = await returning.waitFor("plugin.listPending")
    returning.send({
      v: 1,
      type: "plugin.listPending",
      requestId: String(ask.requestId),
      ok: true,
      requests: [openRequest],
    })
    await Bun.sleep(50)

    expect(browser.messages.some((message) => message.type === "plugin.interaction.pending")).toBe(false)
  })

  withServer("a browser asking listPending does not speak for the machine's reattach", async (ctx) => {
    const browser = await ctx.browser()
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    extension.send({ v: 1, type: "plugin.interaction.request", payload: openRequest })
    await browser.waitFor("plugin.interaction.request")

    extension.drop()
    const returning = await ctx.extension()
    const ask = await returning.waitFor("plugin.listPending")
    const reattachId = String(ask.requestId)

    // A browser's own ask arrives first; only the server's own request id may
    // correct the set, so this answer is relayed and corrects nothing.
    browser.send({ v: 1, type: "plugin.listPending", instanceId: "instance-1", requestId: "pending-browser" })
    const browserAsk = await returning.waitFor("plugin.listPending")
    returning.send({ v: 1, type: "plugin.listPending", requestId: String(browserAsk.requestId), ok: true, requests: [] })
    expect(await browser.waitFor("plugin.listPending")).toMatchObject({ requestId: "pending-browser" })

    returning.send({
      v: 1,
      type: "plugin.listPending",
      requestId: reattachId,
      ok: true,
      requests: [askedWhileAway],
    })
    expect(await browser.waitFor("plugin.interaction.pending")).toMatchObject({
      payload: { requests: [askedWhileAway] },
    })
  })
})
