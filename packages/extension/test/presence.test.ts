import { describe, expect, test } from "bun:test"
import { createPiSwitch, type Bus } from "@piswitch/sdk"
import { startServer } from "@piswitch/server"
import { openPeer } from "../../server/test/helpers"
import { ExtensionConnection } from "../src/connection"
import { InteractionBridge } from "../src/interaction"
import { PRESENCE_STATUS_KEY, piSwitchStatusText, presenceStatusText, showPiSwitchStatus, showPresence } from "../src/presence"

const TOKEN = "{{SECRET_b5n3y7w1}}"

/** pi's shared bus, synchronous like the EventEmitter behind it. */
class ScriptedBus implements Bus {
  readonly #handlers = new Map<string, Set<(data: unknown) => void>>()

  emit(channel: string, data: unknown): void {
    for (const handler of [...(this.#handlers.get(channel) ?? [])]) handler(data)
  }

  on(channel: string, handler: (data: unknown) => void): () => void {
    const handlers = this.#handlers.get(channel) ?? new Set()
    handlers.add(handler)
    this.#handlers.set(channel, handlers)
    return () => handlers.delete(handler)
  }
}

async function waitUntil(condition: () => boolean, description: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`)
    await Bun.sleep(5)
  }
}

interface StatusCall {
  key: string
  text: string | undefined
}

function recorder(): { calls: StatusCall[]; ui: { setStatus(key: string, text: string | undefined): void } } {
  const calls: StatusCall[] = []
  return {
    calls,
    ui: {
      setStatus(key, text) {
        calls.push({ key, text })
      },
    },
  }
}

describe("the terminal's presence line", () => {
  test("one browser reads as a count under the extension's own key", () => {
    expect(presenceStatusText(1)).toBe("pi-switch: 1 web")
    expect(presenceStatusText(3)).toBe("pi-switch: 3 web")
    expect(PRESENCE_STATUS_KEY).toBe("pi-switch")
  })

  test("no browser means no line at all, so nothing stale is left in the footer", () => {
    expect(presenceStatusText(0)).toBeUndefined()
    expect(presenceStatusText(-1)).toBeUndefined()
  })

  test("the line is drawn under one stable key, and cleared by passing nothing", () => {
    const { calls, ui } = recorder()

    showPresence(ui, 2)
    showPresence(ui, 0)

    expect(calls).toEqual([
      { key: "pi-switch", text: "pi-switch: 2 web" },
      { key: "pi-switch", text: undefined },
    ])
  })

  test("connection phases render plain dim text on the status line and clear on closed", () => {
    const calls: StatusCall[] = []
    const ui = {
      theme: {
        fg(color: "dim", text: string) {
          return `[${color}]${text}`
        },
      },
      setStatus(key: string, text: string | undefined) {
        calls.push({ key, text })
      },
    }

    expect(piSwitchStatusText({ phase: "connecting" }, 0)).toBe("pi-switch: connecting")
    expect(piSwitchStatusText({ phase: "connected" }, 0)).toBe("pi-switch: connected")
    expect(piSwitchStatusText({ phase: "connected" }, 2)).toBe("pi-switch: 2 web")
    expect(piSwitchStatusText({ phase: "reconnecting", reason: "1006" }, 0)).toBe("pi-switch: reconnecting (1006)")
    expect(piSwitchStatusText({ phase: "error", reason: "4406 protocol_unsupported" }, 0)).toBe(
      "pi-switch: 4406 protocol_unsupported",
    )
    expect(piSwitchStatusText({ phase: "closed" }, 3)).toBeUndefined()

    showPiSwitchStatus(ui, { phase: "connected" }, 1)
    showPiSwitchStatus(ui, { phase: "reconnecting", reason: "1006" }, 0)
    showPiSwitchStatus(ui, { phase: "closed" }, 0)

    expect(calls).toEqual([
      { key: "pi-switch", text: "[dim]pi-switch: 1 web" },
      { key: "pi-switch", text: "[dim]pi-switch: reconnecting (1006)" },
      { key: "pi-switch", text: undefined },
    ])
  })
})

describe("presence at the bus seam", () => {
  test("a browser attaching is what hasRemoteClient answers", async () => {
    const server = startServer({ token: TOKEN, hostname: "127.0.0.1", port: 0, logLevel: "silent" })
    const bus = new ScriptedBus()
    const sdk = createPiSwitch({
      events: bus,
      on: () => () => {},
    })
    const bridge = new InteractionBridge({
      events: bus,
      send: (frame) => connection.sendFrame(frame),
    })
    const connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      hello: {
        instanceId: "presence-instance",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "presence",
      },
      onPresence: (count) => bridge.handlePresence(count),
    })
    bridge.handleSessionStart()
    connection.start()

    const browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    try {
      await waitUntil(() => !sdk.hasRemoteClient(), "the machine to join")
      browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
      await browser.waitFor("tree.snapshot")

      browser.send({ v: 1, type: "history.subscribe", instanceId: "presence-instance" })
      await waitUntil(() => sdk.hasRemoteClient(), "the browser to count as a remote client")

      browser.close()
      await waitUntil(() => !sdk.hasRemoteClient(), "the browser to stop counting")
    } finally {
      browser.close()
      connection.close("test_done")
      await server.stop()
    }
  })
})
