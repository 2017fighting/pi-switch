import { describe, expect, test } from "bun:test"
import {
  checkRead,
  checkWrite,
  isPluginFrame,
  pluginEventSchemaFor,
  pluginInteractionAnswerRequestSchema,
  pluginInteractionClosedFrameSchema,
  pluginInteractionClosedEventSchema,
  pluginInteractionPendingFrameSchema,
  pluginInteractionRequestEventSchema,
  pluginInteractionRequestFrameSchema,
  pluginInteractionResultEventSchema,
  pluginListPendingReplySchema,
  pluginListPendingRequestSchema,
  pluginListPendingFrameSchema,
  interactionIdOf,
} from "../src/index"

/** The SDK's records are opaque here: nothing in this package reads these fields. */
const requestRecord = {
  interactionId: "interaction-1",
  kind: "my-plugin:confirm",
  version: 1,
  payload: { message: "Allow this?", nested: { anything: [1, 2, 3] } },
}

describe("the opaque plugin family", () => {
  test("every plugin type is a plugin frame and nothing else is", () => {
    expect(isPluginFrame("plugin.interaction.request")).toBe(true)
    expect(isPluginFrame("plugin.listPending")).toBe(true)
    expect(isPluginFrame("plugin.notify.posted")).toBe(true)
    expect(isPluginFrame("session.message")).toBe(false)
    expect(isPluginFrame("cmd.prompt")).toBe(false)
  })

  test("the interaction events the extension writes validate with their payload untouched", () => {
    expect(
      checkWrite(pluginInteractionRequestEventSchema, {
        v: 1,
        type: "plugin.interaction.request",
        payload: requestRecord,
      }),
    ).toBe(true)
    expect(
      checkWrite(pluginInteractionResultEventSchema, {
        v: 1,
        type: "plugin.interaction.result",
        payload: { interactionId: "interaction-1", requestId: "attempt-1", ok: false, code: "invalid", reason: "say more" },
      }),
    ).toBe(true)
    expect(
      checkWrite(pluginInteractionClosedEventSchema, {
        v: 1,
        type: "plugin.interaction.closed",
        payload: { interactionId: "interaction-1", resolution: "canceled", source: "local" },
      }),
    ).toBe(true)

    // The payload is carried whole: this package never names a field inside it.
    expect(requestRecord.payload).toEqual({ message: "Allow this?", nested: { anything: [1, 2, 3] } })
  })

  test("a plugin event without a payload is not written", () => {
    expect(checkWrite(pluginInteractionRequestEventSchema, { v: 1, type: "plugin.interaction.request" })).toBe(false)
  })

  test("the server stamps the instance and a seq on every plugin event it fans out", () => {
    expect(
      checkWrite(pluginInteractionClosedFrameSchema, {
        v: 1,
        type: "plugin.interaction.closed",
        seq: 7,
        instanceId: "instance-1",
        payload: { interactionId: "interaction-1", resolution: "answered", source: "remote" },
      }),
    ).toBe(true)
    expect(
      checkWrite(pluginInteractionRequestFrameSchema, {
        v: 1,
        type: "plugin.interaction.request",
        seq: 8,
        instanceId: "instance-1",
        payload: requestRecord,
      }),
    ).toBe(true)
    expect(
      checkWrite(pluginInteractionRequestFrameSchema, {
        v: 1,
        type: "plugin.interaction.request",
        instanceId: "instance-1",
        payload: requestRecord,
      }),
    ).toBe(false)
  })

  test("the extension writes only the three events it may write", () => {
    expect(pluginEventSchemaFor("plugin.interaction.request")).toBeDefined()
    expect(pluginEventSchemaFor("plugin.interaction.result")).toBeDefined()
    expect(pluginEventSchemaFor("plugin.interaction.closed")).toBeDefined()
    expect(pluginEventSchemaFor("plugin.interaction.answer")).toBeUndefined()
    expect(pluginEventSchemaFor("plugin.listPending")).toBeUndefined()
    expect(pluginEventSchemaFor("session.message")).toBeUndefined()
  })

  test("an answer keeps its instance on the browser hop and loses it on the extension hop", () => {
    const payload = { interactionId: "interaction-1", requestId: "attempt-1", answer: "yes" }
    expect(
      checkWrite(pluginInteractionAnswerRequestSchema, {
        v: 1,
        type: "plugin.interaction.answer",
        instanceId: "instance-1",
        payload,
      }),
    ).toBe(true)
    expect(
      checkWrite(pluginInteractionAnswerRequestSchema, { v: 1, type: "plugin.interaction.answer", payload }),
    ).toBe(false)
  })

  test("listPending is a correlated request and its reply carries the cached requests", () => {
    expect(
      checkWrite(pluginListPendingRequestSchema, {
        v: 1,
        type: "plugin.listPending",
        instanceId: "instance-1",
        requestId: "pending-1",
      }),
    ).toBe(true)
    expect(
      checkWrite(pluginListPendingFrameSchema, {
        v: 1,
        type: "plugin.listPending",
        instanceId: "instance-1",
        requestId: "pending-1",
        ok: true,
        requests: [requestRecord],
      }),
    ).toBe(true)
    expect(
      checkWrite(pluginListPendingReplySchema, {
        v: 1,
        type: "plugin.listPending",
        requestId: "pending-1",
        ok: true,
        requests: [],
      }),
    ).toBe(true)
    expect(
      checkWrite(pluginListPendingReplySchema, {
        v: 1,
        type: "plugin.listPending",
        requestId: "pending-1",
        ok: false,
        code: "unsupported",
      }),
    ).toBe(true)
  })

  test("readers tolerate the fields a later payload version adds", () => {
    expect(
      checkRead(pluginInteractionRequestFrameSchema, {
        v: 1,
        type: "plugin.interaction.request",
        seq: 1,
        instanceId: "instance-1",
        payload: { ...requestRecord, futureField: true },
      }),
    ).toBe(true)
  })
})

describe("the corrected open set after a reattach", () => {
  test("the server's pending frame carries the machine's open requests with the instance and a seq", () => {
    expect(
      checkWrite(pluginInteractionPendingFrameSchema, {
        v: 1,
        type: "plugin.interaction.pending",
        seq: 12,
        instanceId: "instance-1",
        payload: { requests: [requestRecord] },
      }),
    ).toBe(true)
  })

  test("an empty set is written, not omitted: the browser must be able to drop everything", () => {
    expect(
      checkWrite(pluginInteractionPendingFrameSchema, {
        v: 1,
        type: "plugin.interaction.pending",
        seq: 13,
        instanceId: "instance-1",
        payload: { requests: [] },
      }),
    ).toBe(true)
    expect(
      checkWrite(pluginInteractionPendingFrameSchema, {
        v: 1,
        type: "plugin.interaction.pending",
        seq: 13,
        instanceId: "instance-1",
        payload: {},
      }),
    ).toBe(false)
  })

  test("the only field read inside a payload is the interaction id", () => {
    expect(interactionIdOf(requestRecord)).toBe("interaction-1")
    expect(interactionIdOf({ interactionId: "interaction-2", anything: [1, 2] })).toBe("interaction-2")
    expect(interactionIdOf({})).toBeUndefined()
    expect(interactionIdOf({ interactionId: 2 })).toBeUndefined()
    expect(interactionIdOf("a string")).toBeUndefined()
    expect(interactionIdOf(null)).toBeUndefined()
  })
})
