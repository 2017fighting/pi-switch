import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startServer, type ServerOptions, type RunningServer } from "../src/server"
import { indexEmbeddedWeb, type EmbeddedFile, type WebAssets } from "../src/web-assets"
import { openPeer, rawUpgradeRequest, type Peer } from "./helpers"

const TEST_TOKEN = "{{SECRET_k3n8f2q9}}"

/** A file as `bun build --compile --asset` embeds it: bytes plus the path they came from. */
function embeddedFile(name: string, type: string, body: string): EmbeddedFile {
  const blob = new Blob([body], { type }) as EmbeddedFile
  Object.defineProperty(blob, "name", { value: name })
  return blob
}

/** One projected record, the shape the extension writes for `session.message`. */
function record(entryId: string, text: string, sequence: number): Record<string, unknown> {
  return {
    entryId,
    kind: "message",
    role: "assistant",
    at: 1_700_000_000_000 + sequence,
    blocks: [{ type: "text", text }],
  }
}

/** Send the two frames a committed record always takes: the record, then its id. */
function sendRecord(peer: Peer, entryId: string, text: string, sequence: number): void {
  peer.send({ v: 1, type: "session.message", record: record(entryId, text, sequence) })
  peer.send({ v: 1, type: "session.entry_id", entryId })
}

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
  /** A compiled binary's embedded build, standing in for what `Bun.embeddedFiles` carries. */
  webAssets?: WebAssets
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
    ...(options.webAssets ? { webAssets: options.webAssets } : {}),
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

  withServer(
    "a compiled binary serves its embedded web build, and a missing file is still a 404",
    {
      webAssets: indexEmbeddedWeb([
        embeddedFile("dist/index.html", "text/html;charset=utf-8", "<!doctype html><title>PiSwitch embedded</title>"),
        embeddedFile("dist/assets/app.js", "text/javascript;charset=utf-8", "console.log('embedded')"),
      ]),
    },
    async ({ server }) => {
      const root = await fetch(`${server.httpUrl}/`)
      expect(root.status).toBe(200)
      expect(root.headers.get("content-type")).toContain("text/html")
      expect(await root.text()).toContain("PiSwitch embedded")

      const asset = await fetch(`${server.httpUrl}/assets/app.js`)
      expect(asset.headers.get("content-type")).toContain("text/javascript")
      expect(await asset.text()).toContain("embedded")

      // A dev build sits on disk in the test fixture; the embedded one must not
      // fall through to it, or a binary could serve a stale neighbouring build.
      const deep = await fetch(`${server.httpUrl}/some/deep/route`)
      expect(await deep.text()).toContain("PiSwitch embedded")

      const missing = await fetch(`${server.httpUrl}/assets/not-there.js`)
      expect(missing.status).toBe(404)
    },
  )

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

  withServer("a machine rename repaints every instance that machine hosts", {}, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const first = await ctx.extension({ instanceId: "instance-1", name: "first" })
    await ctx.extension({ instanceId: "instance-2", name: "second" })
    await browser.waitFor("instance.joined")
    await browser.waitFor("instance.joined")

    // One terminal wrote the name every pi on the machine shares: the server
    // renames both instances, not just the socket that said so.
    first.send({ v: 1, type: "instance.updated", name: "first", machine: { id: "machine-1", name: "studio" } })

    const repainted = [await browser.waitFor("instance.updated"), await browser.waitFor("instance.updated")]
    const ids = repainted.map((frame) => (frame as { instance: { instanceId: string } }).instance.instanceId).sort()
    expect(ids).toEqual(["instance-1", "instance-2"])
    for (const frame of repainted) expect(frame).toMatchObject({ machine: { id: "machine-1", name: "studio" } })

    // A reload paints the heading from the snapshot, so the new name is there too.
    const fresh = await ctx.browser()
    const snapshot = (await fresh.waitFor("tree.snapshot")) as unknown as {
      machines: Array<{ machine: { id: string; name: string } }>
    }
    expect(snapshot.machines[0].machine).toEqual({ id: "machine-1", name: "studio" })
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

  withServer(
    "a cut socket keeps the instance listed and stale, never a leave",
    { staleAfterMs: 60, goneAfterMs: 60 },
    async (ctx) => {
      const browser = await ctx.browser()
      await browser.waitFor("tree.snapshot")
      const extension = await ctx.extension()
      await browser.waitFor("instance.joined")

      // No status code: the extension's process died rather than saying goodbye.
      extension.drop()

      const stale = await browser.waitFor("instance.stale")
      expect(stale).toMatchObject({ instance: { instanceId: "instance-1", state: "stale" } })
      expect(browser.messages.some((message) => message.type === "instance.left")).toBe(false)

      const left = await browser.waitFor("instance.left")
      expect(left).toMatchObject({ instanceId: "instance-1" })
    },
  )

  withServer(
    "a clean close skips the grace window and removes the instance at once",
    { staleAfterMs: 60, goneAfterMs: 60 },
    async (ctx) => {
      const browser = await ctx.browser()
      await browser.waitFor("tree.snapshot")
      const extension = await ctx.extension()
      await browser.waitFor("instance.joined")

      extension.close()

      const left = await browser.waitFor("instance.left")
      expect(left).toMatchObject({ instanceId: "instance-1" })
      await Bun.sleep(100)
      expect(browser.messages.some((message) => message.type === "instance.stale")).toBe(false)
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

describe("server wire: reattaching inside the grace window", () => {
  withServer(
    "a reattached socket comes back live and the ring is reconciled, not cleared",
    { staleAfterMs: 5_000, goneAfterMs: 5_000 },
    async (ctx) => {
      const browser = await ctx.browser()
      await browser.waitFor("tree.snapshot")
      const extension = await ctx.extension()
      await browser.waitFor("instance.joined")

      extension.send({ v: 1, type: "session.head", sessionId: "session-1", leafId: "a1", entryCount: 2 })
      sendRecord(extension, "u1", "before the drop", 1)
      sendRecord(extension, "a1", "still here", 2)
      await browser.waitFor("session.entry_id")
      await browser.waitFor("session.entry_id")

      extension.drop()
      const returning = await ctx.extension({ name: "refactor-wire" })

      // The instance never left the tree: the same id came back inside the window.
      const updated = await browser.waitFor("instance.updated")
      expect(updated).toMatchObject({ instance: { instanceId: "instance-1", state: "live" } })
      expect(browser.messages.some((message) => message.type === "instance.left")).toBe(false)

      // The server asks the machine what happened after the last entry it holds.
      const cursor = await returning.waitFor("history.page")
      expect(cursor).toMatchObject({
        instanceId: "instance-1",
        afterEntryId: "a1",
        branch: "active",
      })
      returning.send({
        v: 1,
        type: "history.page",
        requestId: cursor.requestId,
        leafId: "a3",
        entryCount: 4,
        records: [record("u2", "while away", 3), record("a3", "caught up", 4)],
        hasOlder: true,
        truncatedByBytes: false,
      })

      const reconciled = await browser.waitFor("instance.snapshot")
      const entryIds = (reconciled.records as Array<Record<string, unknown>>).map((item) => item.entryId)
      expect(entryIds).toEqual(["u1", "a1", "u2", "a3"])
      expect(reconciled).toMatchObject({ leafId: "a3", entryCount: 4 })
    },
  )

  withServer(
    "a stale instance reattaches while the socket it replaced lingers",
    { staleAfterMs: 60, goneAfterMs: 5_000 },
    async (ctx) => {
      const browser = await ctx.browser()
      await browser.waitFor("tree.snapshot")
      const old = await ctx.extension()
      await browser.waitFor("instance.joined")
      await browser.waitFor("instance.stale")

      await ctx.extension({ name: "refactor-wire" })
      const updated = await browser.waitFor("instance.updated")
      expect(updated).toMatchObject({ instance: { instanceId: "instance-1", state: "live" } })

      // The replaced socket closing late must not take the live instance with it.
      old.close()
      await Bun.sleep(80)
      expect(browser.messages.some((message) => message.type === "instance.left")).toBe(false)
    },
  )

  withServer(
    "a cursor the session never had is answered honestly and the instance leaves and rejoins",
    { staleAfterMs: 60, goneAfterMs: 5_000 },
    async (ctx) => {
      const browser = await ctx.browser()
      await browser.waitFor("tree.snapshot")
      const extension = await ctx.extension()
      await browser.waitFor("instance.joined")

      extension.send({ v: 1, type: "session.head", sessionId: "session-1", leafId: "a1", entryCount: 2 })
      sendRecord(extension, "u1", "before the drop", 1)
      await browser.waitFor("session.entry_id")

      extension.drop()
      // The instance is stale by the time it comes back: still the same reattach.
      await browser.waitFor("instance.stale")
      const returning = await ctx.extension({ name: "refactor-wire" })
      const cursor = await returning.waitFor("history.page")
      expect(cursor).toMatchObject({ afterEntryId: "u1" })

      returning.send({
        v: 1,
        type: "history.page",
        requestId: cursor.requestId,
        ok: false,
        code: "unknown_cursor",
      })

      const left = await browser.waitFor("instance.left")
      expect(left).toMatchObject({ instanceId: "instance-1", reason: "unknown_cursor" })
      const joined = await browser.waitFor("instance.joined")
      expect(joined).toMatchObject({ instance: { instanceId: "instance-1", state: "live" } })

      // The new binding starts from an empty ring: nothing of the old session survives.
      browser.send({ v: 1, type: "history.subscribe", instanceId: "instance-1" })
      const snapshot = await browser.waitFor("instance.snapshot")
      expect(snapshot).toMatchObject({ records: [], entryCount: 0 })
    },
  )

  withServer(
    "a stale instance takes no commands until it comes back",
    { staleAfterMs: 60, goneAfterMs: 5_000 },
    async (ctx) => {
      const browser = await ctx.browser()
      await browser.waitFor("tree.snapshot")
      await ctx.extension()
      await browser.waitFor("instance.joined")
      await browser.waitFor("instance.stale")

      browser.send({ v: 1, type: "cmd.abort", instanceId: "instance-1", requestId: "abort-stale" })
      expect(await browser.waitFor("res.error")).toMatchObject({
        instanceId: "instance-1",
        requestId: "abort-stale",
        code: "instance_not_found",
      })
    },
  )
})

describe("server wire: commands", () => {
  withServer("a prompt reaches the extension without the instance id and its disposition comes back", {}, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "cmd.prompt",
      instanceId: "instance-1",
      requestId: "request-1",
      text: "run the tests",
      expand: true,
    })

    const command = await extension.waitFor("cmd.prompt")
    expect(command).toEqual({
      v: 1,
      type: "cmd.prompt",
      requestId: "request-1",
      text: "run the tests",
      expand: true,
    })
    expect(command.instanceId).toBeUndefined()

    extension.send({ v: 1, type: "res.prompt", requestId: "request-1", ok: true, disposition: "started" })
    const response = await browser.waitFor("res.prompt")
    expect(response).toEqual({
      v: 1,
      type: "res.prompt",
      instanceId: "instance-1",
      requestId: "request-1",
      ok: true,
      disposition: "started",
    })
  })

  withServer("steer and follow-up keep the browser's choice", {}, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "cmd.prompt",
      instanceId: "instance-1",
      requestId: "steer-1",
      text: "correct course",
      streamingBehavior: "steer",
      expand: true,
    })
    browser.send({
      v: 1,
      type: "cmd.prompt",
      instanceId: "instance-1",
      requestId: "follow-1",
      text: "then run the tests",
      streamingBehavior: "followUp",
      expand: true,
    })

    const steer = await extension.waitFor("cmd.prompt")
    const follow = await extension.waitFor("cmd.prompt")
    expect(steer).toMatchObject({ requestId: "steer-1", streamingBehavior: "steer" })
    expect(follow).toMatchObject({ requestId: "follow-1", streamingBehavior: "followUp" })

    extension.send({ v: 1, type: "res.prompt", requestId: "steer-1", ok: true, disposition: "queued" })
    extension.send({ v: 1, type: "res.prompt", requestId: "follow-1", ok: true, disposition: "queued" })
    expect(await browser.waitFor("res.prompt")).toMatchObject({ requestId: "steer-1", disposition: "queued" })
    expect(await browser.waitFor("res.prompt")).toMatchObject({ requestId: "follow-1", disposition: "queued" })
  })

  withServer("an abort is relayed and answered", {}, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({ v: 1, type: "cmd.abort", instanceId: "instance-1", requestId: "abort-1" })
    const command = await extension.waitFor("cmd.abort")
    expect(command).toEqual({ v: 1, type: "cmd.abort", requestId: "abort-1" })

    extension.send({ v: 1, type: "res.abort", requestId: "abort-1", ok: true })
    expect(await browser.waitFor("res.abort")).toEqual({
      v: 1,
      type: "res.abort",
      instanceId: "instance-1",
      requestId: "abort-1",
      ok: true,
    })

    // pi's own settled run is how the browser sees the abort land.
    extension.send({ v: 1, type: "session.run", phase: "settled", aborted: true })
    expect(await browser.waitFor("session.run")).toMatchObject({
      instanceId: "instance-1",
      phase: "settled",
      aborted: true,
    })
  })

  withServer("a command to a vanished instance fails fast with instance_not_found", {}, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")

    browser.send({
      v: 1,
      type: "cmd.prompt",
      instanceId: "gone-instance",
      requestId: "request-gone",
      text: "hello?",
      expand: true,
    })

    expect(await browser.waitFor("res.error")).toEqual({
      v: 1,
      type: "res.error",
      instanceId: "gone-instance",
      requestId: "request-gone",
      code: "instance_not_found",
    })
  })

  withServer("a command to an instance that has left fails fast", {}, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")
    extension.close()
    await browser.waitFor("instance.left")

    browser.send({ v: 1, type: "cmd.abort", instanceId: "instance-1", requestId: "abort-gone" })
    expect(await browser.waitFor("res.error")).toMatchObject({
      instanceId: "instance-1",
      requestId: "abort-gone",
      code: "instance_not_found",
    })
  })

  withServer("an info command crosses both hops without leaking instanceId", {}, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({ v: 1, type: "cmd.info", instanceId: "instance-1", requestId: "info-1", action: "export" })
    expect(await extension.waitFor("cmd.info")).toEqual({
      v: 1,
      type: "cmd.info",
      requestId: "info-1",
      action: "export",
    })

    extension.send({
      v: 1,
      type: "res.info",
      requestId: "info-1",
      action: "export",
      ok: true,
      html: "<!doctype html><p>hi</p>",
      filename: "session.html",
    })
    expect(await browser.waitFor("res.info")).toEqual({
      v: 1,
      type: "res.info",
      instanceId: "instance-1",
      requestId: "info-1",
      action: "export",
      ok: true,
      html: "<!doctype html><p>hi</p>",
      filename: "session.html",
    })
  })

  withServer("unknown fields on commands and responses are ignored on read and dropped by the relay", {}, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "cmd.abort",
      instanceId: "instance-1",
      requestId: "abort-extra",
      extraFutureField: "ignored",
    })
    expect(await extension.waitFor("cmd.abort")).toEqual({
      v: 1,
      type: "cmd.abort",
      requestId: "abort-extra",
    })

    extension.send({
      v: 1,
      type: "res.abort",
      requestId: "abort-extra",
      ok: true,
      extraFutureField: "ignored",
    })
    expect(await browser.waitFor("res.abort")).toEqual({
      v: 1,
      type: "res.abort",
      instanceId: "instance-1",
      requestId: "abort-extra",
      ok: true,
    })
  })
})

describe("server wire: the live queue", () => {
  withServer("a queue frame reaches the browser stamped with its instance", {}, async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    extension.send({ v: 1, type: "session.queue", steering: ["left a bit"], followUp: ["then this"] })
    const frame = await browser.waitFor("session.queue")
    expect(frame).toMatchObject({
      v: 1,
      type: "session.queue",
      instanceId: "instance-1",
      steering: ["left a bit"],
      followUp: ["then this"],
    })
    expect(Number.isInteger(frame.seq)).toBe(true)
  })
})
