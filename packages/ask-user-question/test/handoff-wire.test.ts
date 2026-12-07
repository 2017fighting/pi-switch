import { afterEach, describe, expect, test } from "bun:test"
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent"
import { ChunkAssembler, readIncoming, type Envelope } from "@piswitch/protocol"
import { startServer, type RunningServer } from "@piswitch/server"
import { ExtensionConnection } from "../../extension/src/connection.ts"
import { InteractionBridge } from "../../extension/src/interaction.ts"
import { openPeer, type Peer } from "../../server/test/helpers.ts"
import { QUESTIONNAIRE_KIND } from "../answer.ts"
import { registerAskUserQuestionTool } from "../ask-user-question.ts"
import { answerPayload } from "./fixtures.ts"
import { scriptedPi } from "./support.ts"

const TOKEN = "{{SECRET_q9f2h6m1}}"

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

const params = {
  questions: [
    {
      question: "Which colour?",
      header: "Colour",
      multiSelect: false,
      options: [
        { label: "Red", description: "warm" },
        { label: "Blue", description: "cool", preview: "```\n#0000ff\n```" },
      ],
    },
  ],
}

/**
 * A terminal that is open but silent: the dialog mounts and the human never
 * touches it, so any answer this call returns can only have come from the web.
 */
function silentDialog(): ExtensionToolContext {
  return {
    hasUI: true,
    mode: "tui",
    cwd: "/tmp/questionnaire-cwd",
    isProjectTrusted: () => false,
    ui: {
      custom: () => new Promise(() => {}),
      notify: () => {},
      onTerminalInput: () => () => {},
    },
  } as unknown as ExtensionToolContext
}

interface Wire {
  received: Envelope[]
  /** The `plugin.interaction.request` the browser's card would draw. */
  request: {
    kind: string
    version: number
    payload: { questions: Array<{ question: string; options: Array<Record<string, unknown>> }> }
    interactionId: string
    instanceId: string
  }
  /** The plugin's answer to the tool call, once the browser has answered it. */
  answer: { content: Array<{ text: string }>; details: Record<string, unknown> }
  result: Envelope
  closed: Envelope
}

/**
 * The whole hand-off over the real wire: pi's bus → the SDK → the pi-switch
 * extension → a real server → a real browser socket → back. The browser stands
 * where the web client's card stands: it reads the request the plugin put out,
 * resolves it with the plugin's own answer shape, and sends it.
 */
async function wire(): Promise<Wire> {
  server = startServer({ token: TOKEN, hostname: "127.0.0.1", port: 0, logLevel: "silent" })

  browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
  const received: Envelope[] = []
  const assembler = new ChunkAssembler()
  browser.socket.addEventListener("message", (event: MessageEvent) => {
    if (typeof event.data !== "string") return
    const read = readIncoming(event.data, assembler)
    if (read === null || !read.ok) return
    received.push(read.frame)
  })
  browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
  await browser.waitFor("tree.snapshot")

  // pi's bus, with the questionnaire and the pi-switch extension both on it, as a
  // real `pi` runs them.
  const scripted = scriptedPi()
  const interactions = new InteractionBridge({
    events: scripted.bus,
    send: (frame) => connection?.sendFrame(frame),
  })
  const established = new ExtensionConnection({
    server: `ws://127.0.0.1:${server.port}`,
    token: TOKEN,
    hello: {
      instanceId: "questionnaire-instance",
      machine: { id: "machine-1", name: "workstation" },
      cwd: { path: "/home/dev/project", label: "~/project" },
      name: "questionnaire-wire",
    },
    onPlugin: (frame) => interactions.handleAnswer(frame),
    onRequest: (frame) => {
      if (frame.type === "plugin.listPending") interactions.handleListPending(frame, String(frame.requestId))
    },
  })
  connection = established
  established.start()

  scripted.startSession()
  interactions.handleSessionStart()
  registerAskUserQuestionTool(scripted.pi)
  await browser.waitFor("instance.joined")

  const running = scripted.tool.execute("call-1", params, undefined, undefined, silentDialog()) as Promise<{
    content: Array<{ text: string }>
    details: Record<string, unknown>
  }>

  // The browser's card: the plugin's request arrives stamped with the instance, and
  // the payload is exactly what the plugin asked.
  const pushed = (await browser.waitFor("plugin.interaction.request")) as unknown as {
    instanceId: string
    payload: Wire["request"]
  }
  const request = { ...pushed.payload, instanceId: pushed.instanceId }

  browser.send({
    v: 1,
    type: "plugin.interaction.answer",
    instanceId: pushed.instanceId,
    payload: { interactionId: request.interactionId, requestId: "browser-attempt-1", answer: answerPayload },
  })

  const result = await browser.waitFor("plugin.interaction.result")
  const closed = await browser.waitFor("plugin.interaction.closed")
  const answer = await running

  return { received, request, answer, result, closed }
}

describe("the flagship hand-off, end to end", () => {
  test("a browser answers over the real server and the plugin receives the answer", async () => {
    const { request, answer, result, closed } = await wire()

    expect(request.kind).toBe(QUESTIONNAIRE_KIND)
    expect(request.version).toBe(1)
    expect(request.payload.questions[0]!.question).toBe("Which colour?")
    // The preview travels inline in the payload the browser drew.
    expect(request.payload.questions[0]!.options[1]).toEqual({
      label: "Blue",
      description: "cool",
      preview: "```\n#0000ff\n```",
    })

    // The plugin's verdict on that attempt, and the one close that ends the card.
    expect(result).toMatchObject({
      instanceId: "questionnaire-instance",
      payload: { ok: true, requestId: "browser-attempt-1" },
    })
    expect(closed).toMatchObject({
      instanceId: "questionnaire-instance",
      payload: { resolution: "answered", source: "remote" },
    })

    // The human never touched the terminal dialog, so this is the web's answer.
    expect(answer.content[0]!.text).toContain("User has answered your questions:")
    expect(answer.content[0]!.text).toContain("Blue")
    expect(answer.details).toMatchObject({
      cancelled: false,
      answers: [{ questionIndex: 0, question: "Which colour?", kind: "option", answer: "Blue" }],
    })
  })
})
