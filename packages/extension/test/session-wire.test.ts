import { afterEach, describe, expect, test } from "bun:test"
import { startServer, type RunningServer } from "@piswitch/server"
import type { Envelope } from "@piswitch/protocol"
import { openPeer, type Peer } from "../../server/test/helpers"
import { ExtensionConnection } from "../src/connection"
import { SessionBridge, type ProjectablePiEvent } from "../src/session-bridge"

const TOKEN = "{{SECRET_s4w9t1y6}}"

const PROJECTED_TYPES = new Set([
  "session.message_delta",
  "session.message",
  "session.tool",
  "session.run",
  "session.compaction",
  "session.queue",
  "session.thinking_level",
])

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

async function waitUntil(condition: () => boolean, description: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`)
    await Bun.sleep(5)
  }
}

/**
 * A scripted extension: real `ExtensionConnection` and real `SessionBridge`
 * against the real server, with the pi event stream written by the test instead
 * of read from a pi process.
 */
async function scriptedExtension(script: ProjectablePiEvent[]): Promise<{
  sessionFrames: () => Envelope[]
  browser: Peer
}> {
  server = startServer({ token: TOKEN, hostname: "127.0.0.1", port: 0, logLevel: "silent" })

  browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
  const received: Envelope[] = []
  browser.socket.addEventListener("message", (event: MessageEvent) => {
    const data = event.data
    if (typeof data === "string") received.push(JSON.parse(data) as Envelope)
  })
  browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
  await browser.waitFor("tree.snapshot")

  connection = new ExtensionConnection({
    server: `ws://127.0.0.1:${server.port}`,
    token: TOKEN,
    hello: {
      instanceId: "scripted-instance",
      machine: { id: "machine-1", name: "workstation" },
      cwd: { path: "/home/dev/project", label: "~/project" },
      name: "refactor-wire",
    },
  })
  const bridge = new SessionBridge({ send: (frame) => connection?.sendEvent(frame) })
  connection.start()
  await browser.waitFor("instance.joined")

  for (const event of script) bridge.handle(event)

  return {
    browser,
    sessionFrames: () => received.filter((frame) => String(frame.type).startsWith("session.")),
  }
}

describe("a scripted extension through the real server", () => {
  test("the projected stream reaches the browser in order, and nothing raw crosses", async () => {
    const script: ProjectablePiEvent[] = [
      { type: "agent_start" },
      { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Hmm" } },
      { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Reading" } },
      { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: " it." } },
      {
        type: "message_end",
        message: {
          role: "assistant",
          timestamp: 1_700_000_000_000,
          content: [
            { type: "thinking", thinking: "Hmm" },
            { type: "text", text: "Reading it." },
            { type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.ts" } },
          ],
        },
      },
      { type: "tool_execution_start", toolCallId: "call-1", toolName: "read", args: { path: "a.ts" } },
      {
        type: "tool_execution_update",
        toolCallId: "call-1",
        toolName: "read",
        partialResult: { content: [{ type: "text", text: "line 1" }] },
      },
      {
        type: "tool_execution_end",
        toolCallId: "call-1",
        toolName: "read",
        result: { content: [{ type: "text", text: "line 1\nline 2" }] },
        isError: false,
        durationMs: 18,
      },
      {
        type: "message_end",
        message: {
          role: "toolResult",
          timestamp: 1_700_000_001_000,
          toolCallId: "call-1",
          toolName: "read",
          isError: false,
          content: [{ type: "text", text: "line 1\nline 2" }],
        },
      },
      { type: "agent_end" },
      { type: "agent_settled", aborted: false },
      { type: "thinking_level_select", level: "high" },
    ]

    const scripted = await scriptedExtension(script)
    const expectedCount = 12

    await waitUntil(() => scripted.sessionFrames().length >= expectedCount, `${expectedCount} session frames`)
    const frames = scripted.sessionFrames()

    expect(frames.map((frame) => frame.type)).toEqual([
      "session.run",
      "session.message_delta",
      "session.message_delta",
      "session.message_delta",
      "session.message",
      "session.tool",
      "session.tool",
      "session.tool",
      "session.message",
      "session.run",
      "session.run",
      "session.thinking_level",
    ])

    // The server stamps the socket's instance, not anything the extension said.
    expect(frames.every((frame) => frame.instanceId === "scripted-instance")).toBe(true)
    for (const frame of frames) expect(PROJECTED_TYPES.has(String(frame.type))).toBe(true)

    expect(frames[1]).toMatchObject({ contentIndex: 0, thinking: "Hmm" })
    expect(frames[3]).toMatchObject({ contentIndex: 1, text: " it." })
    expect(frames[4]).toMatchObject({
      record: {
        kind: "message",
        role: "assistant",
        blocks: [
          { type: "thinking", thinking: "Hmm", truncated: false },
          { type: "text", text: "Reading it." },
          { type: "toolCall", toolCallId: "call-1", name: "read", input: { path: "a.ts" } },
        ],
      },
    })
    expect(frames[6]).toMatchObject({ phase: "update", toolCallId: "call-1", text: "line 1" })
    expect(frames[7]).toMatchObject({ phase: "end", text: "line 1\nline 2", isError: false, durationMs: 18 })
    expect(frames[8]).toMatchObject({ record: { role: "toolResult", blocks: [{ text: "line 1\nline 2" }] } })
    expect(frames[11]).toMatchObject({ level: "high" })

    const seqs = frames.map((frame) => Number(frame.seq))
    expect(seqs.every((seq) => Number.isInteger(seq))).toBe(true)
    expect([...seqs].sort((left, right) => left - right)).toEqual(seqs)

    const wire = JSON.stringify(frames)
    for (const raw of ["assistantMessageEvent", "partialResult", "contentIndex\":0,\"partial", "tool_execution_", "agent_start"]) {
      expect(wire).not.toContain(raw)
    }
  })

  test("the server relays projected session frames and drops the rest", async () => {
    server = startServer({ token: TOKEN, hostname: "127.0.0.1", port: 0, logLevel: "silent" })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    const received: Envelope[] = []
    browser.socket.addEventListener("message", (event: MessageEvent) => {
      if (typeof event.data === "string") received.push(JSON.parse(event.data) as Envelope)
    })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    const extension = await openPeer(`ws://127.0.0.1:${server.port}/ext`, {
      Authorization: `Bearer ${TOKEN}`,
    })
    extension.send({
      v: 1,
      type: "hello",
      role: "extension",
      protocol: { min: 1, max: 1 },
      instanceId: "raw-instance",
      machine: { id: "machine-1", name: "workstation" },
      cwd: { path: "/home/dev/project", label: "~/project" },
      name: "refactor-wire",
    })
    await browser.waitFor("instance.joined")

    // Raw pi event families, and a session frame with a payload this version does not define.
    extension.send({ v: 1, type: "auto_retry_start", attempt: 1, delayMs: 5000 } as never)
    extension.send({ v: 1, type: "session.run", phase: "bogus" } as never)
    extension.send({ v: 1, type: "session.run", phase: "start" } as never)

    await waitUntil(() => received.some((frame) => frame.type === "session.run"), "the projected frame")
    await Bun.sleep(50)

    const sessionFrames = received.filter((frame) => String(frame.type).startsWith("session."))
    expect(sessionFrames).toHaveLength(1)
    expect(sessionFrames[0]).toMatchObject({ type: "session.run", phase: "start", instanceId: "raw-instance" })
    expect(received.map((frame) => frame.type)).not.toContain("auto_retry_start")
  })
})

describe("a command relayed through the real connection", () => {
  test("the browser's prompt reaches the extension and the response finds the browser", async () => {
    server = startServer({ token: TOKEN, hostname: "127.0.0.1", port: 0, logLevel: "silent" })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    const commands: Envelope[] = []
    connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      hello: {
        instanceId: "command-instance",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "command-target",
      },
      onCommand: (frame) => {
        commands.push(frame)
        connection?.sendFrame({
          v: 1,
          type: "res.prompt",
          requestId: String(frame.requestId),
          ok: true,
          disposition: "queued",
        })
      },
    })
    connection.start()
    await browser.waitFor("instance.joined")

    browser.send({
      v: 1,
      type: "cmd.prompt",
      instanceId: "command-instance",
      requestId: "r1",
      text: "steer it",
      streamingBehavior: "steer",
      expand: true,
    })

    const response = await browser.waitFor("res.prompt")
    expect(commands).toHaveLength(1)
    expect(commands[0]).toMatchObject({ type: "cmd.prompt", requestId: "r1", text: "steer it" })
    expect(commands[0]?.instanceId).toBeUndefined()
    expect(response).toEqual({
      v: 1,
      type: "res.prompt",
      instanceId: "command-instance",
      requestId: "r1",
      ok: true,
      disposition: "queued",
    })
  })
})
