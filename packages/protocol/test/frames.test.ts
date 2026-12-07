import { describe, expect, test } from "bun:test"
import {
  PROTOCOL_CLOSE_CODE,
  PROTOCOL_VERSION,
  checkRead,
  checkWrite,
  encodeFrame,
  heartbeatSchema,
  helloExtensionSchema,
  helloWebSchema,
  instanceJoinedSchema,
  instanceLeftSchema,
  instanceStaleSchema,
  instanceUpdatedSchema,
  presenceEventSchema,
  protocolSupportsVersion,
  readFrame,
  treeSnapshotSchema,
} from "../src/index"

const machine = { id: "machine-1", name: "workstation" }
const cwd = { path: "/home/dev/project", label: "~/project" }
const instance = {
  instanceId: "instance-1",
  name: "refactor-wire",
  model: "anthropic/claude",
  cwd,
  state: "live" as const,
  hasPendingInteraction: false,
  seq: 1,
}

describe("written frames", () => {
  test("the protocol closes with the agreed mismatch code and reports v1", () => {
    expect(PROTOCOL_VERSION).toBe(1)
    expect(PROTOCOL_CLOSE_CODE).toBe(4406)
  })

  test("a web hello validates", () => {
    const frame = {
      v: 1,
      type: "hello",
      role: "web",
      protocol: { min: 1, max: 1 },
    }
    expect(checkWrite(helloWebSchema, frame)).toBe(true)
  })

  test("an extension hello carries machine, cwd, session name and instance id", () => {
    const frame = {
      v: 1,
      type: "hello",
      role: "extension",
      protocol: { min: 1, max: 1 },
      instanceId: "instance-1",
      machine,
      cwd,
      name: "refactor-wire",
    }
    expect(checkWrite(helloExtensionSchema, frame)).toBe(true)
    expect(checkWrite(helloExtensionSchema, { ...frame, cwd: undefined })).toBe(false)
  })

  test("a tree snapshot nests machine, cwd and instance", () => {
    const frame = {
      v: 1,
      type: "tree.snapshot",
      seq: 4,
      machines: [{ machine, cwds: [{ cwd, instances: [instance] }] }],
    }
    expect(checkWrite(treeSnapshotSchema, frame)).toBe(true)
  })

  test("every instance delta writes", () => {
    expect(checkWrite(instanceJoinedSchema, { v: 1, type: "instance.joined", seq: 1, machine, instance })).toBe(
      true,
    )
    expect(checkWrite(instanceUpdatedSchema, { v: 1, type: "instance.updated", seq: 2, instance })).toBe(true)
    expect(
      checkWrite(instanceStaleSchema, { v: 1, type: "instance.stale", seq: 3, instance: { ...instance, state: "stale" } }),
    ).toBe(true)
    expect(
      checkWrite(instanceLeftSchema, { v: 1, type: "instance.left", seq: 4, instanceId: "instance-1", reason: "socket_closed" }),
    ).toBe(true)
  })

  test("an extension heartbeat is valid", () => {
    expect(checkWrite(heartbeatSchema, { v: 1, type: "heartbeat" })).toBe(true)
  })

  test("writers are strict about unknown fields", () => {
    expect(checkWrite(heartbeatSchema, { v: 1, type: "heartbeat", surprise: true })).toBe(false)
  })
})

describe("reading frames", () => {
  test("readers ignore unknown fields within v1", () => {
    const frame = {
      v: 1,
      type: "hello",
      role: "extension",
      protocol: { min: 1, max: 1 },
      instanceId: "instance-1",
      machine,
      cwd,
      name: "refactor-wire",
      futureField: { anything: true },
    }
    expect(checkRead(helloExtensionSchema, frame)).toBe(true)
  })

  test("readers ignore unknown frame types", () => {
    const read = readFrame(JSON.stringify({ v: 1, type: "future.frame", payload: 42 }))
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.frame.type).toBe("future.frame")
  })

  test("malformed input is rejected rather than thrown", () => {
    expect(readFrame("{not json")).toEqual({ ok: false, code: "invalid_json" })
    expect(readFrame(JSON.stringify({ hello: "world" }))).toEqual({ ok: false, code: "invalid_envelope" })
  })

  test("an encoded frame can be decoded again", () => {
    const frame = { v: 1 as const, type: "heartbeat" as const }
    const read = readFrame(encodeFrame(frame))
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.frame).toEqual(frame)
  })
})

describe("protocol negotiation", () => {
  test("a range containing v1 is supported", () => {
    expect(protocolSupportsVersion({ min: 1, max: 1 })).toBe(true)
    expect(protocolSupportsVersion({ min: 0, max: 3 })).toBe(true)
  })

  test("a range excluding v1 is unsupported", () => {
    expect(protocolSupportsVersion({ min: 2, max: 2 })).toBe(false)
    expect(protocolSupportsVersion({ min: 0, max: 0 })).toBe(false)
  })
})

describe("presence", () => {
  test("the server tells an extension how many web clients are subscribed to it", () => {
    expect(checkWrite(presenceEventSchema, { v: 1, type: "presence.updated", remoteClients: 2 })).toBe(true)
    expect(checkWrite(presenceEventSchema, { v: 1, type: "presence.updated", remoteClients: 0 })).toBe(true)
  })

  test("presence is a count, never an identity", () => {
    expect(checkWrite(presenceEventSchema, { v: 1, type: "presence.updated", remoteClients: -1 })).toBe(false)
    expect(
      checkWrite(presenceEventSchema, { v: 1, type: "presence.updated", remoteClients: 1.5 }),
    ).toBe(false)
    expect(checkWrite(presenceEventSchema, { v: 1, type: "presence.updated" })).toBe(false)
  })
})
