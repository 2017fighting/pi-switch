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

describe("server wire: configuration commands", () => {
  withServer("a config command reaches the extension without the instance id, and its outcome comes back", async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "cmd.config",
      instanceId: "instance-1",
      requestId: "cfg-1",
      action: "thinking",
      value: "high",
    })

    const command = await extension.waitFor("cmd.config")
    expect(command).toEqual({ v: 1, type: "cmd.config", requestId: "cfg-1", action: "thinking", value: "high" })
    expect(command.instanceId).toBeUndefined()

    extension.send({
      v: 1,
      type: "res.config",
      requestId: "cfg-1",
      action: "thinking",
      ok: true,
      value: "high",
    })

    expect(await browser.waitFor("res.config")).toEqual({
      v: 1,
      type: "res.config",
      instanceId: "instance-1",
      requestId: "cfg-1",
      action: "thinking",
      ok: true,
      value: "high",
    })
  })

  withServer("compact instructions survive the relay, and a settings readout comes back", async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")
    const extension = await ctx.extension()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "cmd.config",
      instanceId: "instance-1",
      requestId: "cfg-2",
      action: "compact",
      instructions: "focus on the wire work",
    })
    expect(await extension.waitFor("cmd.config")).toMatchObject({ instructions: "focus on the wire work" })

    browser.send({ v: 1, type: "cmd.config", instanceId: "instance-1", requestId: "cfg-3", action: "settings" })
    await extension.waitFor("cmd.config")
    extension.send({
      v: 1,
      type: "res.config",
      requestId: "cfg-3",
      action: "settings",
      ok: true,
      settingsText: '{\n  "apiKey": "[redacted]"\n}\n',
    })
    const reply = await browser.waitFor("res.config")
    expect(reply.settingsText).toContain("[redacted]")
  })

  withServer("a command for an instance that has gone fails fast rather than waiting", async (ctx) => {
    const browser = await ctx.browser()
    await browser.waitFor("tree.snapshot")

    browser.send({ v: 1, type: "cmd.config", instanceId: "instance-gone", requestId: "cfg-4", action: "model", value: "a/b" })
    expect(await browser.waitFor("res.error")).toMatchObject({ code: "instance_not_found", requestId: "cfg-4" })
  })
})
