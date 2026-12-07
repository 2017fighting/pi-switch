import { describe, expect, test } from "bun:test"
import {
  ORIGIN_MARKER_TYPE,
  checkRead,
  checkWrite,
  cmdAbortRequestSchema,
  cmdAbortSchema,
  cmdPromptRequestSchema,
  cmdPromptSchema,
  originMarkerSchema,
  promptDispositionSchema,
  resAbortEventSchema,
  resAbortSchema,
  resErrorSchema,
  resPromptEventSchema,
  resPromptSchema,
  streamingBehaviorSchema,
} from "../src/index"

const request = {
  v: 1 as const,
  type: "cmd.prompt" as const,
  instanceId: "instance-1",
  requestId: "request-1",
  text: "run the tests",
  expand: true as const,
}

describe("prompt commands", () => {
  test("a browser prompt names its instance and always expands templates", () => {
    expect(checkWrite(cmdPromptRequestSchema, request)).toBe(true)
    expect(checkWrite(cmdPromptRequestSchema, { ...request, expand: false })).toBe(false)
    expect(checkWrite(cmdPromptRequestSchema, { ...request, expand: undefined })).toBe(false)
  })

  test("a streaming prompt carries steer or followUp", () => {
    expect(checkWrite(cmdPromptRequestSchema, { ...request, streamingBehavior: "steer" })).toBe(true)
    expect(checkWrite(cmdPromptRequestSchema, { ...request, streamingBehavior: "followUp" })).toBe(true)
    expect(checkWrite(cmdPromptRequestSchema, { ...request, streamingBehavior: "later" })).toBe(false)
    expect(checkWrite(streamingBehaviorSchema, "steer")).toBe(true)
  })

  test("an image attachment is pi's image content shape", () => {
    const frame = {
      ...request,
      attachments: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }],
    }
    expect(checkWrite(cmdPromptRequestSchema, frame)).toBe(true)
    expect(
      checkWrite(cmdPromptRequestSchema, {
        ...request,
        attachments: [{ type: "text", data: "nope", mimeType: "image/png" }],
      }),
    ).toBe(false)
  })

  test("the extension hop does not repeat the instance id", () => {
    const { instanceId: _instanceId, ...command } = request
    expect(checkWrite(cmdPromptSchema, command)).toBe(true)
    expect(checkWrite(cmdPromptSchema, { ...command, instanceId: "instance-1" })).toBe(false)
  })

  test("readers still ignore fields a later version adds", () => {
    expect(checkRead(cmdPromptRequestSchema, { ...request, future: { a: 1 } })).toBe(true)
  })
})

describe("abort and responses", () => {
  test("abort is a correlated request", () => {
    expect(checkWrite(cmdAbortRequestSchema, { v: 1, type: "cmd.abort", instanceId: "instance-1", requestId: "r1" })).toBe(
      true,
    )
    const { instanceId: _instanceId, ...command } = { v: 1 as const, type: "cmd.abort" as const, instanceId: "instance-1", requestId: "r1" }
    expect(checkWrite(cmdAbortSchema, command)).toBe(true)
  })

  test("a prompt response carries pi's disposition", () => {
    expect(
      checkWrite(resPromptEventSchema, { v: 1, type: "res.prompt", requestId: "r1", ok: true, disposition: "started" }),
    ).toBe(true)
    expect(
      checkWrite(resPromptEventSchema, { v: 1, type: "res.prompt", requestId: "r1", ok: true, disposition: "queued" }),
    ).toBe(true)
    expect(
      checkWrite(resPromptEventSchema, { v: 1, type: "res.prompt", requestId: "r1", ok: true, disposition: "handled" }),
    ).toBe(true)
    expect(
      checkWrite(resPromptEventSchema, { v: 1, type: "res.prompt", requestId: "r1", ok: true, disposition: "maybe" }),
    ).toBe(false)
    expect(promptDispositionSchema).toBeDefined()
  })

  test("the server-stamped response repeats the instance id", () => {
    expect(
      checkWrite(resPromptSchema, {
        v: 1,
        type: "res.prompt",
        instanceId: "instance-1",
        requestId: "r1",
        ok: true,
        disposition: "queued",
      }),
    ).toBe(true)
    expect(
      checkWrite(resAbortSchema, { v: 1, type: "res.abort", instanceId: "instance-1", requestId: "r1", ok: true }),
    ).toBe(true)
    expect(
      checkWrite(resAbortEventSchema, { v: 1, type: "res.abort", requestId: "r1", ok: false }),
    ).toBe(true)
  })

  test("a failure names its instance, request and code", () => {
    expect(
      checkWrite(resErrorSchema, {
        v: 1,
        type: "res.error",
        instanceId: "instance-1",
        requestId: "r1",
        code: "instance_not_found",
      }),
    ).toBe(true)
    expect(
      checkWrite(resErrorSchema, { v: 1, type: "res.error", instanceId: "instance-1", requestId: "r1" }),
    ).toBe(false)
  })
})

describe("the origin marker", () => {
  test("it names the entry it belongs to and only ever marks the web", () => {
    expect(ORIGIN_MARKER_TYPE).toBe("piswitch:origin")
    expect(checkWrite(originMarkerSchema, { requestId: "r1", origin: "web", entryId: "entry-1" })).toBe(true)
    expect(checkWrite(originMarkerSchema, { requestId: "r1", origin: "terminal", entryId: "entry-1" })).toBe(false)
    expect(checkWrite(originMarkerSchema, { requestId: "r1", origin: "web" })).toBe(false)
  })
})
