import { describe, expect, test } from "bun:test"
import {
  cmdSessionListRequestSchema,
  cmdSessionListSchema,
  cmdSessionRequestSchema,
  cmdSessionSchema,
  cmdSessionTreeRequestSchema,
  cmdSessionTreeSchema,
  checkRead,
  checkWrite,
  resSessionEventSchema,
  resSessionListEventSchema,
  resSessionListSchema,
  resSessionSchema,
  resSessionTreeEventSchema,
  resSessionTreeSchema,
  sessionActionSchema,
  sessionSummarySchema,
  sessionTargetField,
  sessionTargetMissing,
  sessionTreeEntrySchema,
} from "../src/index"

const LIFECYCLE_ACTIONS = ["new", "resume", "tree", "fork", "clone", "reload", "quit"] as const

const newCommand = {
  v: 1 as const,
  type: "cmd.session" as const,
  instanceId: "instance-1",
  requestId: "request-1",
  action: "new" as const,
}

describe("the seven lifecycle actions", () => {
  test("each of pi's browser-reachable session actions is named once", () => {
    for (const action of LIFECYCLE_ACTIONS) expect(checkWrite(sessionActionSchema, action)).toBe(true)
    expect(checkWrite(sessionActionSchema, "switch")).toBe(false)
    expect(checkWrite(sessionActionSchema, "")).toBe(false)
  })

  test("the browser names the instance it ends, and the extension hop does not repeat it", () => {
    expect(checkWrite(cmdSessionRequestSchema, newCommand)).toBe(true)
    expect(checkWrite(cmdSessionRequestSchema, { ...newCommand, instanceId: undefined })).toBe(false)
    expect(checkWrite(cmdSessionRequestSchema, { ...newCommand, action: "reboot" })).toBe(false)

    const { instanceId: _instanceId, ...command } = newCommand
    expect(checkWrite(cmdSessionSchema, command)).toBe(true)
    expect(checkWrite(cmdSessionSchema, { ...command, instanceId: "instance-1" })).toBe(false)
  })

  test("a resume names a session file and a tree move names an entry", () => {
    expect(
      checkWrite(cmdSessionRequestSchema, { ...newCommand, action: "resume", sessionPath: "/sessions/one.jsonl" }),
    ).toBe(true)
    expect(
      checkWrite(cmdSessionRequestSchema, { ...newCommand, action: "tree", entryId: "entry-4" }),
    ).toBe(true)
    expect(checkWrite(cmdSessionRequestSchema, { ...newCommand, sessionPath: "/sessions/one.jsonl" })).toBe(true)
  })

  test("the field an action requires is owned by the protocol, not by each caller", () => {
    expect(sessionTargetField("resume")).toBe("sessionPath")
    expect(sessionTargetField("tree")).toBe("entryId")
    expect(sessionTargetField("fork")).toBe("entryId")
    expect(sessionTargetField("clone")).toBeUndefined()
    expect(sessionTargetField("new")).toBeUndefined()
    expect(sessionTargetField("reload")).toBeUndefined()
    expect(sessionTargetField("quit")).toBeUndefined()
  })

  test("a command that needs a target and has none is caught before it reaches pi", () => {
    expect(sessionTargetMissing({ action: "new" })).toBe(false)
    expect(sessionTargetMissing({ action: "quit" })).toBe(false)
    expect(sessionTargetMissing({ action: "resume" })).toBe(true)
    expect(sessionTargetMissing({ action: "resume", entryId: "entry-4" })).toBe(true)
    expect(sessionTargetMissing({ action: "resume", sessionPath: "/sessions/one.jsonl" })).toBe(false)
    expect(sessionTargetMissing({ action: "tree" })).toBe(true)
    expect(sessionTargetMissing({ action: "tree", sessionPath: "/sessions/one.jsonl" })).toBe(true)
    expect(sessionTargetMissing({ action: "fork", entryId: "entry-4" })).toBe(false)
    expect(sessionTargetMissing({ action: "clone", entryId: "" })).toBe(false)
    expect(sessionTargetMissing({ action: "clone" })).toBe(false)
  })
})

describe("the lifecycle responses", () => {
  test("an outcome names the action it ran and whether pi cancelled it", () => {
    const event = {
      v: 1 as const,
      type: "res.session" as const,
      requestId: "request-1",
      ok: true as const,
      action: "tree" as const,
      cancelled: false,
    }
    expect(checkWrite(resSessionEventSchema, event)).toBe(true)
    expect(checkWrite(resSessionEventSchema, { ...event, cancelled: true })).toBe(true)
    expect(checkWrite(resSessionEventSchema, { ...event, cancelled: undefined })).toBe(false)
    expect(checkWrite(resSessionEventSchema, { ...event, action: "reboot" })).toBe(false)

    expect(checkWrite(resSessionSchema, { ...event, instanceId: "instance-1" })).toBe(true)
    expect(checkWrite(resSessionSchema, event)).toBe(false)
  })

  test("readers ignore fields a later version adds", () => {
    expect(checkRead(cmdSessionRequestSchema, { ...newCommand, future: 1 })).toBe(true)
  })
})

describe("the picker requests", () => {
  test("the session list is asked for and answered by request id", () => {
    expect(
      checkWrite(cmdSessionListRequestSchema, {
        v: 1,
        type: "cmd.session_list",
        instanceId: "instance-1",
        requestId: "list-1",
      }),
    ).toBe(true)
    expect(checkWrite(cmdSessionListSchema, { v: 1, type: "cmd.session_list", requestId: "list-1" })).toBe(true)
    expect(checkWrite(cmdSessionListSchema, { v: 1, type: "cmd.session_list", requestId: "list-1", instanceId: "x" })).toBe(
      false,
    )
  })

  test("a session summary carries what a picker shows and the path it would switch to", () => {
    const summary = {
      path: "/sessions/one.jsonl",
      name: "refactor-wire",
      firstMessage: "Make the frames flat",
      modifiedAt: 1_700_000_000_000,
      messageCount: 12,
    }
    expect(checkWrite(sessionSummarySchema, summary)).toBe(true)
    // An unnamed session has no name at all; the picker falls back to its first message.
    expect(checkWrite(sessionSummarySchema, { ...summary, name: null })).toBe(true)
    expect(checkWrite(sessionSummarySchema, { ...summary, modifiedAt: 1.5 })).toBe(false)
  })

  test("the session tree is asked for and answered by request id", () => {
    expect(
      checkWrite(cmdSessionTreeRequestSchema, {
        v: 1,
        type: "cmd.session_tree",
        instanceId: "instance-1",
        requestId: "tree-1",
      }),
    ).toBe(true)
    expect(checkWrite(cmdSessionTreeSchema, { v: 1, type: "cmd.session_tree", requestId: "tree-1" })).toBe(true)
  })

  test("a tree entry names its parent, its kind and the depth a picker indents by", () => {
    const entry = {
      entryId: "entry-2",
      parentId: "entry-1",
      kind: "message",
      role: "user",
      depth: 1,
      preview: "Make the frames flat",
      at: 1_700_000_000_000,
    }
    expect(checkWrite(sessionTreeEntrySchema, entry)).toBe(true)
    // A root entry has no parent; a compaction has no role.
    expect(checkWrite(sessionTreeEntrySchema, { ...entry, parentId: null, role: null, depth: 0 })).toBe(true)
    expect(checkWrite(sessionTreeEntrySchema, { ...entry, parentId: undefined })).toBe(false)
  })
})

describe("the picker answers", () => {
  test("the list is stamped with the instance the server relayed it from", () => {
    const event = {
      v: 1 as const,
      type: "res.session_list" as const,
      requestId: "list-1",
      sessions: [
        {
          path: "/sessions/one.jsonl",
          name: null,
          firstMessage: "Make the frames flat",
          modifiedAt: 1_700_000_000_000,
          messageCount: 12,
        },
      ],
    }
    expect(checkWrite(resSessionListEventSchema, event)).toBe(true)
    expect(checkWrite(resSessionListSchema, { ...event, instanceId: "instance-1" })).toBe(true)
    expect(checkWrite(resSessionListSchema, event)).toBe(false)
    expect(checkWrite(resSessionListEventSchema, { ...event, sessions: undefined })).toBe(false)
  })

  test("the tree answer carries the leaf the picker marks as current", () => {
    const event = {
      v: 1 as const,
      type: "res.session_tree" as const,
      requestId: "tree-1",
      leafId: "entry-2",
      entries: [
        {
          entryId: "entry-2",
          parentId: null,
          kind: "message",
          role: "user",
          depth: 0,
          preview: "Make the frames flat",
          at: 1_700_000_000_000,
        },
      ],
    }
    expect(checkWrite(resSessionTreeEventSchema, event)).toBe(true)
    expect(checkWrite(resSessionTreeSchema, { ...event, instanceId: "instance-1" })).toBe(true)
    expect(checkWrite(resSessionTreeEventSchema, { ...event, leafId: null })).toBe(true)
    expect(checkWrite(resSessionTreeEventSchema, { ...event, leafId: undefined })).toBe(false)
  })
})
