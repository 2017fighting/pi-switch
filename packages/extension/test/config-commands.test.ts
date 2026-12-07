import { describe, expect, test } from "bun:test"
import { PROTOCOL_VERSION, type ResConfigEvent } from "@piswitch/protocol"
import { ConfigBridge, redactSettings, type ConfigTarget } from "../src/config-commands"

interface Harness {
  bridge: ConfigBridge
  sent: ResConfigEvent[]
  calls: string[]
}

function harness(overrides: Partial<ConfigTarget> = {}): Harness {
  const sent: ResConfigEvent[] = []
  const calls: string[] = []
  const target: ConfigTarget = {
    setModel: async (reference) => {
      calls.push(`setModel:${reference}`)
      return reference === "anthropic/claude-sonnet-4"
    },
    setThinkingLevel: (level) => {
      calls.push(`setThinkingLevel:${level}`)
      return level === "high" || level === "low"
    },
    setSessionName: (name) => {
      calls.push(`setSessionName:${name}`)
    },
    compact: (instructions) => {
      calls.push(`compact:${instructions ?? ""}`)
    },
    settings: () => ({ model: { provider: "anthropic" }, apiKey: "sk-secret", nested: { token: "t" } }),
    ...overrides,
  }
  const bridge = new ConfigBridge({ target, send: (frame) => sent.push(frame) })
  return { bridge, sent, calls }
}

function command(action: string, extra: Record<string, unknown> = {}) {
  return { v: PROTOCOL_VERSION, type: "cmd.config" as const, requestId: "r1", action, ...extra }
}

describe("the configuration bridge", () => {
  test("applies a model the registry resolves, and reports the value", async () => {
    const h = harness()
    await h.bridge.handleFrame(command("model", { value: "anthropic/claude-sonnet-4" }))
    expect(h.calls).toEqual(["setModel:anthropic/claude-sonnet-4"])
    expect(h.sent[0]).toMatchObject({ ok: true, action: "model" })
  })

  test("a model pi refuses is reported as refused, not thrown", async () => {
    const h = harness()
    await h.bridge.handleFrame(command("model", { value: "nobody/nothing" }))
    expect(h.sent[0]).toMatchObject({ ok: false, error: "model_rejected" })
  })

  test("a thinking level the model does not offer is refused", async () => {
    const h = harness()
    await h.bridge.handleFrame(command("thinking", { value: "max" }))
    expect(h.sent[0]).toMatchObject({ ok: false, error: "thinking_level_rejected" })
    const good = harness()
    await good.bridge.handleFrame(command("thinking", { value: "high" }))
    expect(good.sent[0]).toMatchObject({ ok: true, action: "thinking" })
    expect(good.sent[0]).not.toHaveProperty("value")
  })

  test("a name is trimmed, and a blank one is refused rather than applied", async () => {
    const h = harness()
    await h.bridge.handleFrame(command("name", { value: "  refactor-wire  " }))
    expect(h.calls).toEqual(["setSessionName:refactor-wire"])
    expect(h.sent[0]).toMatchObject({ ok: true, value: "refactor-wire" })

    const blank = harness()
    await blank.bridge.handleFrame(command("name", { value: "   " }))
    expect(blank.calls).toEqual([])
    expect(blank.sent[0]).toMatchObject({ ok: false, error: "name_required" })
  })

  test("compact passes its instructions through, and omits them when absent", async () => {
    const h = harness()
    await h.bridge.handleFrame(command("compact", { instructions: "keep the wire notes" }))
    await h.bridge.handleFrame(command("compact"))
    expect(h.calls).toEqual(["compact:keep the wire notes", "compact:"])
  })

  test("settings never carries a credential to the browser", async () => {
    const h = harness()
    await h.bridge.handleFrame(command("settings"))
    const reply = h.sent[0]!
    expect(reply.ok).toBe(true)
    expect(reply.settingsText).toBeDefined()
    expect(reply.settingsText).not.toContain("sk-secret")
    expect(reply.settingsText).toContain("[redacted]")
    // Keys survive so a person can see *that* one is configured.
    expect(reply.settingsText).toContain("apiKey")
  })

  test("frames this bridge does not own are ignored", async () => {
    const h = harness()
    await h.bridge.handleFrame({ v: PROTOCOL_VERSION, type: "cmd.session", requestId: "x", action: "new" })
    await h.bridge.handleFrame({ v: PROTOCOL_VERSION, type: "heartbeat" })
    expect(h.sent).toEqual([])
    expect(h.calls).toEqual([])
  })

  test("a throwing target becomes a failure frame rather than an unhandled rejection", async () => {
    const h = harness({
      setModel: async () => {
        throw new Error("boom")
      },
    })
    await h.bridge.handleFrame(command("model", { value: "a/b" }))
    expect(h.sent[0]).toMatchObject({ ok: false, error: "boom" })
  })
})

describe("redactSettings", () => {
  test("redacts secrets at any depth and keeps the shape", () => {
    const redacted = redactSettings({
      apiKey: "k",
      nested: { refreshToken: "t", name: "keep me" },
      list: [{ password: "p" }],
      count: 3,
    }) as Record<string, unknown>

    expect(redacted.apiKey).toBe("[redacted]")
    expect((redacted.nested as Record<string, unknown>).refreshToken).toBe("[redacted]")
    expect((redacted.nested as Record<string, unknown>).name).toBe("keep me")
    expect(((redacted.list as unknown[])[0] as Record<string, unknown>).password).toBe("[redacted]")
    expect(redacted.count).toBe(3)
  })

  test("non-string values are left alone", () => {
    expect(redactSettings({ maxTokens: 4096 })).toEqual({ maxTokens: 4096 })
    expect(redactSettings(null)).toBe(null)
    expect(redactSettings("plain")).toBe("plain")
  })
})
