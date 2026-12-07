import { describe, expect, test } from "bun:test"
import { PROTOCOL_VERSION, type ResInfoEvent } from "@piswitch/protocol"
import { InfoBridge, escapeHtml, exportDocument, sessionReport, type InfoTarget } from "../src/info"

const branch = [
  { id: "e1", type: "message", message: { role: "user", content: "Wire the chunking <threshold> into the hub" } },
  { id: "e2", type: "message", message: { role: "assistant", content: [{ type: "text", text: "Done & tested." }] } },
  { id: "e3", type: "message", message: { role: "toolResult", content: [{ type: "text", text: "14 passed" }] } },
  { id: "e4", type: "compaction" },
  { id: "e5", type: "custom_message", message: { role: "custom", content: "" } },
]

const target: InfoTarget = {
  branch: () => branch as never,
  contextUsage: () => ({ tokens: 42_000, contextWindow: 200_000, percent: 21 }),
  modelId: () => "anthropic/claude-sonnet-4",
  sessionName: () => "refactor-wire",
  sessionId: () => "session-1",
}

function harness(): { bridge: InfoBridge; sent: ResInfoEvent[] } {
  const sent: ResInfoEvent[] = []
  return { bridge: new InfoBridge({ target, send: (frame) => sent.push(frame) }), sent }
}

describe("the session readout", () => {
  test("counts what the branch holds, by role", () => {
    const text = sessionReport(target)
    expect(text).toContain("refactor-wire")
    expect(text).toContain("session-1")
    expect(text).toContain("anthropic/claude-sonnet-4")
    expect(text).toContain("user messages       1")
    expect(text).toContain("assistant messages  1")
    expect(text).toContain("tool results        1")
    expect(text).toContain("compactions         1")
    expect(text).toContain("42000 / 200000 tokens (21%)")
  })

  test("omits the context line when pi cannot say", () => {
    const text = sessionReport({ ...target, contextUsage: () => undefined })
    expect(text).not.toContain("context  ")
  })
})

describe("the export document", () => {
  test("is a self-contained page carrying the transcript", () => {
    const html = exportDocument(target, new Date("2026-12-07T00:00:00Z"))
    expect(html.startsWith("<!doctype html>")).toBe(true)
    expect(html).toContain("<title>refactor-wire</title>")
    expect(html).toContain("Done &amp; tested.")
    expect(html).toContain("exported 2026-12-07T00:00:00.000Z")
    // A minimal export, not a copy of pi's own renderer.
    expect(html).toContain("PiSwitch")
  })

  test("escapes anything that would break out of the document", () => {
    expect(escapeHtml("<script>&")).toBe("&lt;script&gt;&amp;")
    const html = exportDocument(target)
    expect(html).toContain("&lt;threshold&gt;")
    expect(html).not.toContain("<threshold>")
  })
})

describe("the information bridge", () => {
  test("answers a session request with text", () => {
    const h = harness()
    h.bridge.handleFrame({ v: PROTOCOL_VERSION, type: "cmd.info", requestId: "i1", action: "session" })
    expect(h.sent[0]).toMatchObject({ ok: true, action: "session", requestId: "i1" })
    expect(h.sent[0]?.text).toContain("refactor-wire")
  })

  test("answers an export request with html and a filename", () => {
    const h = harness()
    h.bridge.handleFrame({ v: PROTOCOL_VERSION, type: "cmd.info", requestId: "i2", action: "export" })
    expect(h.sent[0]).toMatchObject({ ok: true, action: "export", filename: "refactor-wire.html" })
    expect(h.sent[0]?.html).toContain("<!doctype html>")
  })

  test("a filename comes from the session name, sanitised, and falls back to the id", () => {
    const h = harness()
    h.bridge.handleFrame({ v: PROTOCOL_VERSION, type: "cmd.info", requestId: "i3", action: "export" })
    expect(h.sent[0]?.filename).toBe("refactor-wire.html")

    const unnamed = new InfoBridge({
      target: { ...target, sessionName: () => "a/b c!" },
      send: (frame) => h.sent.push(frame),
    })
    unnamed.handleFrame({ v: PROTOCOL_VERSION, type: "cmd.info", requestId: "i4", action: "export" })
    expect(h.sent[1]?.filename).toBe("a-b-c.html")
  })

  test("frames this bridge does not own are ignored", () => {
    const h = harness()
    h.bridge.handleFrame({ v: PROTOCOL_VERSION, type: "cmd.config", requestId: "x", action: "model" })
    expect(h.sent).toEqual([])
  })
})
