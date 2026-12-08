import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Envelope } from "@piswitch/protocol"
import { startServer, type RunningServer } from "@piswitch/server"
import { openPeer, type Peer } from "../../server/test/helpers"
import { configFile, readMachine, writeMachineName } from "../src/config"
import { ExtensionConnection, extensionSocketUrl } from "../src/connection"
import { createMachineFollower } from "../src/machine"

const TOKEN = "{{SECRET_q7m2v4x8}}"

async function waitUntil(condition: () => boolean, description: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`)
    await Bun.sleep(5)
  }
}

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

describe("extension connection", () => {
  test("the configured base URL becomes the extension hop", () => {
    expect(extensionSocketUrl("ws://127.0.0.1:7777")).toBe("ws://127.0.0.1:7777/ext")
    expect(extensionSocketUrl("ws://127.0.0.1:7777/ext")).toBe("ws://127.0.0.1:7777/ext")
    expect(extensionSocketUrl("wss://switch.example/base")).toBe("wss://switch.example/base")
  })

  test("dial, hello, rename and a clean close are visible through the server", async () => {
    server = startServer({
      token: TOKEN,
      hostname: "127.0.0.1",
      port: 0,
      logLevel: "silent",
    })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      hello: {
        instanceId: "extension-instance",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "refactor-wire",
      },
    })
    connection.start()

    const joined = await browser.waitFor("instance.joined")
    expect(joined).toMatchObject({
      machine: { id: "machine-1", name: "workstation" },
      instance: {
        instanceId: "extension-instance",
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "refactor-wire",
        state: "live",
      },
    })

    connection.rename("renamed-at-terminal")
    const updated = await browser.waitFor("instance.updated")
    expect(updated).toMatchObject({ instance: { instanceId: "extension-instance", name: "renamed-at-terminal" } })

    connection.close("session_shutdown")
    const left = await browser.waitFor("instance.left")
    expect(left).toMatchObject({ instanceId: "extension-instance" })
  })

  test("a heartbeat re-read of the machine file announces the new name, with no restart", async () => {
    const directory = await mkdtemp(join(tmpdir(), "piswitch-machine-live-"))
    await writeFile(configFile(directory), JSON.stringify({ machine: { id: "machine-1", name: "laptop" } }))

    server = startServer({
      token: TOKEN,
      hostname: "127.0.0.1",
      port: 0,
      logLevel: "silent",
    })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    // The extension as index.ts wires it: the hello carries the name the file had
    // at load, and every heartbeat re-reads the file the other pis on this
    // machine write.
    const follower = createMachineFollower({
      initial: { id: "machine-1", name: "laptop" },
      read: () => readMachine(directory),
      announce: (machine) => connection?.renameMachine(machine),
    })

    connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      heartbeatMs: 20,
      hello: {
        instanceId: "machine-instance",
        machine: { id: "machine-1", name: "laptop" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "machine",
      },
      onHeartbeat: () => void follower.refresh(),
    })
    connection.start()

    expect(await browser.waitFor("instance.joined")).toMatchObject({
      machine: { id: "machine-1", name: "laptop" },
    })

    try {
      await writeMachineName("studio", directory)
      const updated = await browser.waitFor("instance.updated")
      expect(updated).toMatchObject({ instance: { instanceId: "machine-instance" }, machine: { id: "machine-1", name: "studio" } })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("a relayed completion request reaches onRequest, and an answer goes back to the browser", async () => {
    server = startServer({
      token: TOKEN,
      hostname: "127.0.0.1",
      port: 0,
      logLevel: "silent",
    })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    const relayed: string[] = []
    connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      hello: {
        instanceId: "completion-instance",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "completion",
      },
      onRequest: (frame) => {
        relayed.push(frame.type)
        if (frame.type !== "completion.query") return
        connection?.sendFrame({
          v: 1,
          type: "completion.results",
          requestId: String(frame.requestId),
          items: [{ path: "src/main.ts", label: "main.ts", isDirectory: false }],
          truncated: false,
        })
      },
    })
    connection.start()
    await browser.waitFor("instance.joined")

    browser.send({ v: 1, type: "completion.query", instanceId: "completion-instance", requestId: "q1", prefix: "src" })
    const results = await browser.waitFor("completion.results")
    expect(relayed).toEqual(["completion.query"])
    expect(results).toMatchObject({ instanceId: "completion-instance", requestId: "q1" })
  })

  test("a browser's plugin answer reaches onPlugin, stripped of the instance id", async () => {
    server = startServer({
      token: TOKEN,
      hostname: "127.0.0.1",
      port: 0,
      logLevel: "silent",
    })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    const pluginFrames: Envelope[] = []
    connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      hello: {
        instanceId: "plugin-instance",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "plugin",
      },
      onPlugin: (frame) => pluginFrames.push(frame),
    })
    connection.start()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "plugin.interaction.answer",
      instanceId: "plugin-instance",
      payload: { interactionId: "interaction-1", requestId: "attempt-1", answer: "yes" },
    })
    await waitUntil(() => pluginFrames.length === 1, "the answer to reach onPlugin")

    expect(pluginFrames[0]).toEqual({
      v: 1,
      type: "plugin.interaction.answer",
      payload: { interactionId: "interaction-1", requestId: "attempt-1", answer: "yes" },
    })
  })

  test("the server's presence count reaches onPresence, and a cut socket reports nobody watching", async () => {
    server = startServer({
      token: TOKEN,
      hostname: "127.0.0.1",
      port: 0,
      logLevel: "silent",
    })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    const counts: number[] = []
    connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      hello: {
        instanceId: "presence-instance",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "presence",
      },
      onPresence: (count) => counts.push(count),
    })
    connection.start()
    await browser.waitFor("instance.joined")

    browser.send({ v: 1, type: "history.subscribe", instanceId: "presence-instance" })
    await waitUntil(() => counts.includes(1), "the browser to be counted")

    connection.close("test_done")
    // The socket is gone, so the terminal must not keep claiming a watcher.
    await waitUntil(() => counts.at(-1) === 0, "the count to drop on close")
  })

  test("a cut socket dials again with the same instance id and resumes heartbeats", async () => {
    interface Accepted {
      close(code?: number, reason?: string): void
    }
      const hellos: Envelope[] = []
      const heartbeats: number[] = []
      const accepted: Accepted[] = []
      const statuses: Array<{ phase: string; reason?: string }> = []

      // A server stand-in, so the test can cut the socket the way a network does.
      const double = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request, bunServer) {
          if (bunServer.upgrade(request, { data: {} })) return
          return new Response("Expected WebSocket", { status: 426 })
        },
        websocket: {
          open(socket) {
            accepted.push(socket)
          },
          message(_socket, message) {
            const frame = JSON.parse(String(message)) as Envelope
            if (frame.type === "hello") hellos.push(frame)
            if (frame.type === "heartbeat") heartbeats.push(Date.now())
          },
          close() {},
        },
      })

      try {
        connection = new ExtensionConnection({
          server: `ws://127.0.0.1:${double.port}`,
          token: TOKEN,
          reconnectMs: 20,
          heartbeatMs: 20,
          hello: {
            instanceId: "reconnect-instance",
            machine: { id: "machine-1", name: "workstation" },
            cwd: { path: "/home/dev/project", label: "~/project" },
            name: "reconnect",
          },
          onStatus: (status) => statuses.push(status),
        })
        connection.start()
        await waitUntil(() => hellos.length === 1, "the first hello")
        expect(hellos[0]).toMatchObject({ role: "extension", instanceId: "reconnect-instance" })
        expect(statuses.slice(0, 2)).toEqual([{ phase: "connecting" }, { phase: "connected" }])

        // The server goes away without a goodbye; the extension must not vanish.
        accepted[0].close(1001, "going_away")

        await waitUntil(() => hellos.length === 2, "the reconnected hello")
        expect(hellos[1]).toMatchObject({ role: "extension", instanceId: "reconnect-instance" })
        expect(statuses.some((s) => s.phase === "reconnecting" && s.reason === "1001 going_away")).toBe(true)
        expect(statuses.at(-1)).toEqual({ phase: "connected" })

        const before = heartbeats.length
        await waitUntil(() => heartbeats.length > before, "a heartbeat on the new socket")

        connection.close("test_done")
        expect(statuses.at(-1)).toEqual({ phase: "closed" })
        await Bun.sleep(60)
        expect(hellos).toHaveLength(2)
      } finally {
        await double.stop(true)
      }
  })

  test("a server that refuses the protocol is never retried", async () => {
    let hellos = 0
    const double = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request, bunServer) {
        if (bunServer.upgrade(request, { data: {} })) return
        return new Response("Expected WebSocket", { status: 426 })
      },
      websocket: {
        open(socket) {
          socket.close(4406, "protocol_unsupported")
        },
        message() {
          hellos += 1
        },
        close() {},
      },
    })

    try {
      connection = new ExtensionConnection({
        server: `ws://127.0.0.1:${double.port}`,
        token: TOKEN,
        reconnectMs: 20,
        hello: {
          instanceId: "refused-instance",
          machine: { id: "machine-1", name: "workstation" },
          cwd: { path: "/home/dev/project", label: "~/project" },
          name: "refused",
        },
      })
      connection.start()
      await Bun.sleep(100)
      expect(hellos).toBe(0)
    } finally {
      await double.stop(true)
    }
  })

  test("heartbeats keep the instance live past the stale window", async () => {
    server = startServer({
      token: TOKEN,
      hostname: "127.0.0.1",
      port: 0,
      staleAfterMs: 120,
      goneAfterMs: 120,
      logLevel: "silent",
    })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      heartbeatMs: 40,
      hello: {
        instanceId: "heartbeat-instance",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "heartbeat",
      },
    })
    connection.start()
    await browser.waitFor("instance.joined")

    await Bun.sleep(300)
    expect(browser.messages.some((message) => message.type === "instance.stale")).toBe(false)
  })

  test("a frame over the threshold is reassembled before it reaches onCommand", async () => {
    server = startServer({
      token: TOKEN,
      hostname: "127.0.0.1",
      port: 0,
      logLevel: "silent",
    })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    const commands: Envelope[] = []
    connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      hello: {
        instanceId: "chunked-command-instance",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "chunked",
      },
      onCommand: (frame) => commands.push(frame),
    })
    connection.start()
    await browser.waitFor("instance.joined")

    const attachment = "a".repeat(300_000)
    browser.send({
      v: 1,
      type: "cmd.prompt",
      instanceId: "chunked-command-instance",
      requestId: "large-command",
      text: "look",
      expand: true,
      attachments: [{ type: "image", data: attachment, mimeType: "image/png" }],
    })

    await waitUntil(() => commands.length > 0, "the chunked command")
    const relayed = commands[0] as Envelope & { attachments: Array<{ data: string }> }
    expect(relayed.requestId).toBe("large-command")
    expect(relayed.attachments[0]!.data.length).toBe(attachment.length)
  })

  test("an event over the threshold is split on the wire and reassembled by the browser", async () => {
    server = startServer({
      token: TOKEN,
      hostname: "127.0.0.1",
      port: 0,
      logLevel: "silent",
    })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      hello: {
        instanceId: "chunked-event-instance",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "chunked-event",
      },
    })
    connection.start()
    await browser.waitFor("instance.joined")

    const text = "b".repeat(300_000)
    connection.sendEvent({
      v: 1,
      type: "session.message",
      record: {
        kind: "message",
        role: "assistant",
        at: 1,
        blocks: [{ type: "text", text }],
      },
    })

    const frame = await browser.waitFor("session.message", 5000)
    const record = frame.record as { blocks: Array<{ text: string }> }
    expect(record.blocks[0]!.text.length).toBe(text.length)
  })
})
