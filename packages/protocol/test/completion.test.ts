import { describe, expect, test } from "bun:test"
import {
  checkRead,
  checkWrite,
  completionCommandSchema,
  completionFileItemSchema,
  completionListEventSchema,
  completionListRelaySchema,
  completionListRequestSchema,
  completionListSchema,
  completionQueryRelaySchema,
  completionQueryRequestSchema,
  completionResultsEventSchema,
  completionResultsSchema,
} from "../src/index"

const command = {
  name: "skill:research-idea",
  kind: "skill" as const,
  description: "Refine a raw idea into a falsifiable seed",
  available: true,
}

const list = {
  v: 1 as const,
  type: "completion.list" as const,
  commands: [command],
  models: [{ provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" }],
  thinkingLevels: ["low", "high"],
}

describe("the bounded completion lists", () => {
  test("the extension writes them without an instance id or a seq", () => {
    expect(checkWrite(completionListEventSchema, list)).toBe(true)
    expect(checkWrite(completionListEventSchema, { ...list, instanceId: "instance-1" })).toBe(false)
    expect(checkWrite(completionListEventSchema, { ...list, seq: 3 })).toBe(false)
  })

  test("the server fans them out stamped with the instance and a seq", () => {
    const frame = { ...list, seq: 7, instanceId: "instance-1" }
    expect(checkWrite(completionListSchema, frame)).toBe(true)
    expect(checkRead(completionListSchema, frame)).toBe(true)
    expect(checkWrite(completionListSchema, list)).toBe(false)
    expect(
      checkWrite(completionListEventSchema, {
        ...list,
        currentModel: "anthropic/claude-sonnet-4",
        currentThinkingLevel: "high",
      }),
    ).toBe(true)
  })

  test("a command names one of the four kinds and says whether it is available", () => {
    for (const kind of ["extension", "prompt", "skill", "builtin"]) {
      expect(checkWrite(completionCommandSchema, { ...command, kind })).toBe(true)
    }
    expect(checkWrite(completionCommandSchema, { ...command, kind: "tool" })).toBe(false)
    expect(checkWrite(completionCommandSchema, { ...command, available: undefined })).toBe(false)
    expect(checkWrite(completionCommandSchema, { name: "model", kind: "builtin", description: "x", argumentHint: "<id>", available: false })).toBe(true)
  })
})

describe("the file query", () => {
  test("a browser asks for one instance and the extension hop drops the id", () => {
    const request = { v: 1 as const, type: "completion.query" as const, requestId: "r1", instanceId: "instance-1", prefix: "src/ma" }
    expect(checkWrite(completionQueryRequestSchema, request)).toBe(true)

    const { instanceId: _instanceId, ...relay } = request
    expect(checkWrite(completionQueryRelaySchema, relay)).toBe(true)
    expect(checkWrite(completionQueryRelaySchema, request)).toBe(false)
  })

  test("results carry the request id, the ranked items and whether the walk was cut", () => {
    const results = {
      v: 1 as const,
      type: "completion.results" as const,
      requestId: "r1",
      items: [{ path: "src/main.ts", label: "main.ts", isDirectory: false }],
      truncated: false,
    }
    expect(checkWrite(completionResultsEventSchema, results)).toBe(true)
    expect(checkWrite(completionResultsSchema, { ...results, instanceId: "instance-1" })).toBe(true)
    expect(checkWrite(completionResultsSchema, results)).toBe(false)
    expect(checkWrite(completionFileItemSchema, { path: "src/", label: "src/", isDirectory: true })).toBe(true)
    expect(checkWrite(completionFileItemSchema, { path: "src", label: "src" })).toBe(false)
  })
})

describe("the list request", () => {
  test("a browser asks by instance and the extension hop is the same frame with no body", () => {
    const request = { v: 1 as const, type: "completion.list" as const, instanceId: "instance-1" }
    expect(checkWrite(completionListRequestSchema, request)).toBe(true)
    expect(checkWrite(completionListRelaySchema, { v: 1, type: "completion.list" })).toBe(true)
    expect(checkWrite(completionListRelaySchema, request)).toBe(false)
  })
})
