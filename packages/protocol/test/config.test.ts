import { describe, expect, test } from "bun:test"
import {
  PROTOCOL_VERSION,
  checkRead,
  checkWrite,
  cmdConfigRequestSchema,
  cmdConfigSchema,
  resConfigEventSchema,
  resConfigSchema,
} from "../src/index"

const browserCommand = {
  v: PROTOCOL_VERSION,
  type: "cmd.config" as const,
  instanceId: "instance-1",
  requestId: "cfg-1",
  action: "model" as const,
  value: "anthropic/claude-sonnet-4",
}

describe("the configuration command", () => {
  test("a browser names the instance and the action", () => {
    expect(checkWrite(cmdConfigRequestSchema, browserCommand)).toBe(true)
  })

  test("on the extension hop the socket is the instance, so no id rides the frame", () => {
    const { instanceId: _drop, ...extensionHop } = browserCommand
    expect(checkWrite(cmdConfigSchema, extensionHop)).toBe(true)
    expect(checkWrite(cmdConfigSchema, browserCommand)).toBe(false)
  })

  test("every action the ticket names is writable", () => {
    for (const action of ["model", "thinking", "compact", "name", "settings"] as const) {
      const frame = { ...browserCommand, action }
      expect(checkWrite(cmdConfigRequestSchema, frame)).toBe(true)
    }
  })

  test("an action this version does not know is a write error", () => {
    expect(checkWrite(cmdConfigRequestSchema, { ...browserCommand, action: "theme" })).toBe(false)
  })

  test("writers are strict about unknown fields, readers are not", () => {
    const extra = { ...browserCommand, surprise: true }
    expect(checkWrite(cmdConfigRequestSchema, extra)).toBe(false)
    expect(checkRead(cmdConfigRequestSchema, extra)).toBe(true)
  })

  test("a compact command may carry instructions and no value", () => {
    expect(
      checkWrite(cmdConfigSchema, {
        v: PROTOCOL_VERSION,
        type: "cmd.config",
        requestId: "cfg-2",
        action: "compact",
        instructions: "focus on the wire work",
      }),
    ).toBe(true)
  })
})

describe("the configuration outcome", () => {
  test("a success carries the value now in effect", () => {
    expect(
      checkWrite(resConfigEventSchema, {
        v: PROTOCOL_VERSION,
        type: "res.config",
        requestId: "cfg-1",
        action: "thinking",
        ok: true,
        value: "high",
      }),
    ).toBe(true)
  })

  test("a refusal carries an error and no value", () => {
    expect(
      checkWrite(resConfigEventSchema, {
        v: PROTOCOL_VERSION,
        type: "res.config",
        requestId: "cfg-1",
        action: "model",
        ok: false,
        error: "model_rejected",
      }),
    ).toBe(true)
  })

  test("the server-stamped form adds the instance id", () => {
    const event = {
      v: PROTOCOL_VERSION,
      type: "res.config" as const,
      requestId: "cfg-1",
      action: "settings" as const,
      ok: true,
      settingsText: "{}\n",
    }
    expect(checkWrite(resConfigEventSchema, event)).toBe(true)
    expect(checkWrite(resConfigSchema, event)).toBe(false)
    expect(checkWrite(resConfigSchema, { ...event, instanceId: "instance-1" })).toBe(true)
  })
})
