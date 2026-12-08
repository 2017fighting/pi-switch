import { describe, expect, test } from "bun:test"
import type { SessionSummary, SessionTreeEntry } from "@piswitch/protocol"
import {
  LIFECYCLE_COMMANDS,
  cancelledNotice,
  endsInstance,
  forkPointOptions,
  leftNotice,
  lifecycleCommandFor,
  opensPicker,
  pickerFilled,
  pickerFailed,
  sessionListRequest,
  sessionPickerOptions,
  sessionTreeRequest,
  sheetOpened,
  treeDisplayOptions,
  treePickerOptions,
  treePickerOptions,
  type LifecycleAction,
} from "../src/lifecycle"

const TERMINAL_SPELLING: Record<LifecycleAction, string> = {
  new: "/new",
  resume: "/resume",
  tree: "/tree",
  fork: "/fork",
  clone: "/clone",
  reload: "/reload",
  quit: "/quit",
}

describe("the seven lifecycle commands", () => {
  test("each one is the terminal command it stands in for", () => {
    expect(LIFECYCLE_COMMANDS.map((command) => command.action)).toEqual([
      "new",
      "resume",
      "tree",
      "fork",
      "clone",
      "reload",
      "quit",
    ])
    for (const command of LIFECYCLE_COMMANDS) {
      expect(command.name).toBe(TERMINAL_SPELLING[command.action])
    }
  })

  test("the four that end the instance or close pi without picking confirm first", () => {
    const confirming = LIFECYCLE_COMMANDS.filter((command) => command.confirmation).map((command) => command.action)
    expect(confirming).toEqual(["new", "clone", "reload", "quit"])
    expect(opensPicker("resume")).toBe(true)
    expect(opensPicker("clone")).toBe(false)
    expect(opensPicker("new")).toBe(false)

    // Only a tree move keeps the instance: it moves the leaf inside the session.
    expect(endsInstance("tree")).toBe(false)
    for (const action of ["new", "resume", "fork", "clone", "reload", "quit"] as const) {
      expect(endsInstance(action)).toBe(true)
    }
  })

  test("a confirmation names the consequence instead of asking a bare question", () => {
    const quit = LIFECYCLE_COMMANDS.find((command) => command.action === "quit")!
    expect(quit.confirmation!.title).toBe("End the terminal pi?")
    expect(quit.confirmation!.body).toContain("pi process")
    expect(quit.confirmation!.body).toContain("leaves the tree")

    const start = LIFECYCLE_COMMANDS.find((command) => command.action === "new")!
    expect(start.confirmation!.body).toContain("leaves the tree")

    const reload = LIFECYCLE_COMMANDS.find((command) => command.action === "reload")!
    expect(reload.confirmation!.body).toContain("extensions")
  })

  test("the pickers ask the machine for the list they draw", () => {
    const pickers = Object.fromEntries(
      LIFECYCLE_COMMANDS.filter((command) => command.picker).map((command) => [command.action, command.picker!.source]),
    )
    expect(pickers).toEqual({ resume: "sessions", tree: "tree", fork: "forkPoints" })
  })
})

describe("opening a command", () => {
  test("a command with a consequence opens its confirmation", () => {
    expect(sheetOpened("quit")).toEqual({ step: "confirm", action: "quit" })
  })

  test("a command with a picker opens empty and waits for the machine", () => {
    expect(sheetOpened("resume")).toEqual({ step: "pick", action: "resume", status: "loading" })
    expect(sheetOpened("tree")).toEqual({ step: "pick", action: "tree", status: "loading" })
  })

  test("the machine's answer fills the picker, and a failure says why", () => {
    const loading = sheetOpened("resume")
    const options = [{ id: "/sessions/one.jsonl", label: "refactor-wire", depth: 0 }]

    expect(pickerFilled(loading, options)).toEqual({ step: "pick", action: "resume", status: "ready", options })
    expect(pickerFailed(loading, "The machine did not answer.")).toEqual({
      step: "pick",
      action: "resume",
      status: "failed",
      message: "The machine did not answer.",
    })
    // A closed sheet is not filled behind the reader's back.
    expect(pickerFilled({ step: "closed" }, options)).toEqual({ step: "closed" })
  })
})

describe("picker options", () => {
  const unnamed: SessionSummary = {
    path: "/sessions/one.jsonl",
    name: null,
    firstMessage: "Make the frames flat",
    modifiedAt: 1_700_000_000_000,
    messageCount: 12,
  }

  test("a session is labelled by pi's name, or its first message when it has none", () => {
    expect(sessionPickerOptions([unnamed])[0]).toMatchObject({
      id: "/sessions/one.jsonl",
      label: "Make the frames flat",
    })
    const named = { ...unnamed, name: "refactor-wire", path: "/sessions/two.jsonl" }
    expect(sessionPickerOptions([named])[0]).toMatchObject({ id: "/sessions/two.jsonl", label: "refactor-wire" })
  })

  test("a session option says how old and how big it is", () => {
    const [option] = sessionPickerOptions([unnamed])
    expect(option.detail).toContain("12 messages")
    expect(option.detail).toContain("2023-11-14")
  })

  test("a tree option keeps the depth a branch indents by, and marks where the leaf is", () => {
    const entries: SessionTreeEntry[] = [
      { entryId: "entry-1", parentId: null, kind: "message", role: "user", depth: 0, preview: "first", at: 1 },
      { entryId: "entry-2", parentId: "entry-1", kind: "message", role: "assistant", depth: 1, preview: "second", at: 2 },
    ]

    expect(treePickerOptions(entries, "entry-2")).toEqual([
      { id: "entry-1", label: "first", detail: "message", depth: 0 },
      { id: "entry-2", label: "second", detail: "message · current", depth: 1 },
    ])
  })

  test("treeDisplayOptions keeps linear chains flat, skips bookkeeping noise, and indents only on branches", () => {
    const entries: SessionTreeEntry[] = [
      { entryId: "u1", parentId: null, kind: "message", role: "user", depth: 0, preview: "root prompt", at: 1 },
      { entryId: "mc1", parentId: "u1", kind: "model_change", role: null, depth: 1, preview: "model_change", at: 2 },
      { entryId: "a1", parentId: "mc1", kind: "message", role: "assistant", depth: 2, preview: "first reply", at: 3 },
      { entryId: "u2", parentId: "a1", kind: "message", role: "user", depth: 3, preview: "branch A", at: 4 },
      { entryId: "a2", parentId: "u2", kind: "message", role: "assistant", depth: 4, preview: "reply A", at: 5 },
      { entryId: "u3", parentId: "a1", kind: "message", role: "user", depth: 3, preview: "branch B", at: 6 },
      { entryId: "a3", parentId: "u3", kind: "message", role: "assistant", depth: 4, preview: "reply B", at: 7 },
    ]

    const display = treeDisplayOptions(entries, "a3")
    // Bookkeeping entry mc1 is omitted because it is not the leaf
    expect(display.map((o) => o.id)).toEqual(["u1", "a1", "u2", "a2", "u3", "a3"])
    // u1 -> a1 is linear -> indent 0; u2 and u3 fork from a1 -> indent 1; their linear children stay at indent 1
    expect(display.map((o) => [o.id, o.indent, o.connector ?? null, o.active, o.isCurrent])).toEqual([
      ["u1", 0, null, true, false],
      ["a1", 0, null, true, false],
      ["u2", 1, "├─ ", false, false],
      ["a2", 1, null, false, false],
      ["u3", 1, "└─ ", true, false],
      ["a3", 1, null, true, true],
    ])
  })

  test("fork offers only the user message points a branch can start from", () => {
    const entries: SessionTreeEntry[] = [
      { entryId: "entry-1", parentId: null, kind: "message", role: "user", depth: 0, preview: "first", at: 1 },
      { entryId: "entry-2", parentId: "entry-1", kind: "message", role: "assistant", depth: 1, preview: "second", at: 2 },
      { entryId: "entry-3", parentId: "entry-2", kind: "compaction", role: null, depth: 2, preview: "compaction", at: 3 },
      { entryId: "entry-4", parentId: "entry-3", kind: "message", role: "user", depth: 3, preview: "third", at: 4 },
    ]

    expect(forkPointOptions(entries).map((option) => option.id)).toEqual(["entry-1", "entry-4"])
  })
})

describe("the command a picked option sends", () => {
  test("resume names the session file and a tree move names the entry", () => {
    expect(lifecycleCommandFor("instance-1", "request-1", "resume", "/sessions/one.jsonl")).toEqual({
      v: 1,
      type: "cmd.session",
      instanceId: "instance-1",
      requestId: "request-1",
      action: "resume",
      sessionPath: "/sessions/one.jsonl",
    })
    expect(lifecycleCommandFor("instance-1", "request-1", "tree", "entry-4")).toEqual({
      v: 1,
      type: "cmd.session",
      instanceId: "instance-1",
      requestId: "request-1",
      action: "tree",
      entryId: "entry-4",
    })
  })

  test("a command that acts on nothing in particular carries no target", () => {
    expect(lifecycleCommandFor("instance-1", "request-1", "quit")).toEqual({
      v: 1,
      type: "cmd.session",
      instanceId: "instance-1",
      requestId: "request-1",
      action: "quit",
    })
  })

  test("the picker relays are requests of their own", () => {
    expect(sessionListRequest("instance-1", "list-1")).toEqual({
      v: 1,
      type: "cmd.session_list",
      instanceId: "instance-1",
      requestId: "list-1",
    })
    expect(sessionTreeRequest("instance-1", "tree-1")).toEqual({
      v: 1,
      type: "cmd.session_tree",
      instanceId: "instance-1",
      requestId: "tree-1",
    })
  })
})

describe("what the browser says afterwards", () => {
  test("every command that takes the instance away leaves a notice explaining the new tree", () => {
    for (const action of ["new", "resume", "fork", "clone", "reload"] as const) {
      const notice = leftNotice(action)
      expect(notice.length).toBeGreaterThan(0)
      expect(notice).toContain("instance")
    }
  })

  test("the quit notice says the terminal pi is gone, because nothing replaces it", () => {
    expect(leftNotice("quit")).toContain("terminal pi")
    expect(leftNotice("quit")).toContain("nothing replaces it")
  })

  test("a cancelled replacement says nothing moved", () => {
    expect(cancelledNotice("new")).toContain("pi cancelled")
    expect(cancelledNotice("new")).toContain("Nothing moved")
  })
})
