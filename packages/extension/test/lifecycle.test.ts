import { describe, expect, test } from "bun:test"
import type { Envelope, SessionSummary } from "@piswitch/protocol"
import {
  LifecycleBridge,
  projectSessionTree,
  type ForkPosition,
  type LifecycleOutcome,
  type LifecycleTarget,
  type SessionTree,
  type SessionTreeNode,
} from "../src/lifecycle"

interface Harness {
  bridge: LifecycleBridge
  frames: Envelope[]
  calls: string[]
  /** The next answer pi gives for a session replacement. */
  cancelled: boolean
  /** Make the next call into pi throw, as a rejected pi promise does. */
  failNext: boolean
  types(): string[]
  sessions: SessionSummary[]
  tree: SessionTree
}

function createHarness(): Harness {
  const frames: Envelope[] = []
  const calls: string[] = []

  const harness = {
    frames,
    calls,
    cancelled: false,
    failNext: false,
    sessions: [] as SessionSummary[],
    tree: { leafId: null, entries: [] } as SessionTree,
  } as Harness

  const outcome = (): Promise<LifecycleOutcome> => {
    if (harness.failNext) {
      harness.failNext = false
      return Promise.reject(new Error("pi refused"))
    }
    return Promise.resolve({ cancelled: harness.cancelled })
  }

  const target: LifecycleTarget = {
    newSession: () => {
      calls.push("newSession")
      return outcome()
    },
    switchSession: (sessionPath) => {
      calls.push(`switchSession ${sessionPath}`)
      return outcome()
    },
    navigateTree: (entryId) => {
      calls.push(`navigateTree ${entryId}`)
      return outcome()
    },
    fork: (entryId, position: ForkPosition) => {
      calls.push(`fork ${entryId} ${position}`)
      return outcome()
    },
    reload: () => {
      calls.push("reload")
      return harness.failNext ? Promise.reject(new Error("pi refused")) : Promise.resolve()
    },
    shutdown: () => {
      calls.push("shutdown")
    },
    listSessions: () => {
      calls.push("listSessions")
      return harness.failNext ? Promise.reject(new Error("no session dir")) : Promise.resolve(harness.sessions)
    },
    sessionTree: () => {
      calls.push("sessionTree")
      return harness.tree
    },
  }

  harness.bridge = new LifecycleBridge({ target, send: (frame) => frames.push(frame as Envelope) })
  harness.types = () => frames.map((frame) => frame.type)
  return harness
}

function command(action: string, extra: Record<string, unknown> = {}): Envelope {
  return { v: 1, type: "cmd.session", requestId: "request-1", action, ...extra }
}

describe("a lifecycle command reaches pi's own session control", () => {
  test("/new starts a new session and reports that nothing was cancelled", async () => {
    const harness = createHarness()
    await harness.bridge.handleFrame(command("new"))

    expect(harness.calls).toEqual(["newSession"])
    expect(harness.frames).toEqual([
      { v: 1, type: "res.session", requestId: "request-1", ok: true, action: "new", cancelled: false },
    ])
  })

  test("/resume switches to the session file the picker chose", async () => {
    const harness = createHarness()
    await harness.bridge.handleFrame(command("resume", { sessionPath: "/sessions/one.jsonl" }))

    expect(harness.calls).toEqual(["switchSession /sessions/one.jsonl"])
    expect(harness.frames[0]).toMatchObject({ type: "res.session", action: "resume", cancelled: false })
  })

  test("/tree moves the leaf and leaves the instance alive", async () => {
    const harness = createHarness()
    await harness.bridge.handleFrame(command("tree", { entryId: "entry-4" }))

    expect(harness.calls).toEqual(["navigateTree entry-4"])
    expect(harness.frames[0]).toMatchObject({ type: "res.session", action: "tree" })
  })

  test("/fork restores the prompt at the entry and /clone keeps the branch", async () => {
    const forked = createHarness()
    await forked.bridge.handleFrame(command("fork", { entryId: "entry-4" }))
    expect(forked.calls).toEqual(["fork entry-4 before"])

    const cloned = createHarness()
    await cloned.bridge.handleFrame(command("clone", { entryId: "entry-4" }))
    expect(cloned.calls).toEqual(["fork entry-4 at"])
  })

  test("/reload re-evaluates the extension and /quit asks pi to exit", async () => {
    const reloaded = createHarness()
    await reloaded.bridge.handleFrame(command("reload"))
    expect(reloaded.calls).toEqual(["reload"])
    expect(reloaded.frames[0]).toMatchObject({ type: "res.session", action: "reload", cancelled: false })

    const quit = createHarness()
    await quit.bridge.handleFrame(command("quit"))
    expect(quit.calls).toEqual(["shutdown"])
    expect(quit.frames[0]).toMatchObject({ type: "res.session", action: "quit", cancelled: false })
  })

  test("a replacement pi cancelled is reported so the browser keeps the view", async () => {
    const harness = createHarness()
    harness.cancelled = true
    await harness.bridge.handleFrame(command("new"))

    expect(harness.frames[0]).toMatchObject({ type: "res.session", ok: true, action: "new", cancelled: true })
  })
})

describe("a lifecycle command that cannot run says why", () => {
  test("a command with no target never reaches pi", async () => {
    for (const action of ["resume", "tree", "fork", "clone"]) {
      const harness = createHarness()
      await harness.bridge.handleFrame(command(action))

      expect(harness.calls).toEqual([])
      expect(harness.frames).toEqual([
        { v: 1, type: "res.error", requestId: "request-1", code: "session_target_missing" },
      ])
    }
  })

  test("a rejected pi call is a failed command, not a silent one", async () => {
    const harness = createHarness()
    harness.failNext = true
    await harness.bridge.handleFrame(command("new"))

    expect(harness.frames).toEqual([
      { v: 1, type: "res.error", requestId: "request-1", code: "session_failed" },
    ])
  })

  test("frames this bridge does not own are ignored", async () => {
    const harness = createHarness()
    await harness.bridge.handleFrame({ v: 1, type: "cmd.prompt", requestId: "r1", text: "hi", expand: true })
    await harness.bridge.handleFrame(command("reboot"))
    await harness.bridge.handleFrame({ v: 1, type: "heartbeat" })

    expect(harness.calls).toEqual([])
    expect(harness.frames).toEqual([])
  })
})

describe("the pickers get their data from the machine", () => {
  test("the session list is relayed as pi reports it", async () => {
    const harness = createHarness()
    harness.sessions = [
      {
        path: "/sessions/one.jsonl",
        name: "refactor-wire",
        firstMessage: "Make the frames flat",
        modifiedAt: 1_700_000_000_000,
        messageCount: 12,
      },
    ]
    await harness.bridge.handleFrame({ v: 1, type: "cmd.session_list", requestId: "list-1" })

    expect(harness.calls).toEqual(["listSessions"])
    expect(harness.frames).toEqual([
      { v: 1, type: "res.session_list", requestId: "list-1", sessions: harness.sessions },
    ])
  })

  test("a session list that cannot be read is a failed request", async () => {
    const harness = createHarness()
    harness.failNext = true
    await harness.bridge.handleFrame({ v: 1, type: "cmd.session_list", requestId: "list-1" })

    expect(harness.frames).toEqual([
      { v: 1, type: "res.error", requestId: "list-1", code: "session_list_failed" },
    ])
  })

  test("the session tree is relayed with the leaf the picker marks", async () => {
    const harness = createHarness()
    harness.tree = {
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
    await harness.bridge.handleFrame({ v: 1, type: "cmd.session_tree", requestId: "tree-1" })

    expect(harness.calls).toEqual(["sessionTree"])
    expect(harness.frames).toEqual([
      {
        v: 1,
        type: "res.session_tree",
        requestId: "tree-1",
        leafId: "entry-2",
        entries: harness.tree.entries,
      },
    ])
  })
})

describe("pi's session tree becomes entries a picker can draw", () => {
  const userEntry = (id: string, text: string, timestamp = "2026-01-02T03:04:05.000Z"): SessionTreeNode => ({
    entry: { id, parentId: null, type: "message", timestamp, message: { role: "user", content: text } },
    children: [],
  })

  test("depth follows the branches and a root has no parent", () => {
    const tree = projectSessionTree(
      [
        {
          entry: { id: "entry-1", parentId: null, type: "message", timestamp: "2026-01-02T03:04:05.000Z", message: { role: "user", content: "first" } },
          children: [userEntry("entry-2", "second")],
        },
      ],
      "entry-2",
    )

    expect(tree.leafId).toBe("entry-2")
    expect(tree.entries.map((entry) => [entry.entryId, entry.depth])).toEqual([
      ["entry-1", 0],
      ["entry-2", 1],
    ])
    expect(tree.entries[0]).toMatchObject({ parentId: null, role: "user", preview: "first" })
  })

  test("only text content becomes the preview, and it is capped", () => {
    const long = "x".repeat(400)
    const tree = projectSessionTree(
      [
        {
          entry: {
            id: "entry-1",
            parentId: null,
            type: "message",
            timestamp: "2026-01-02T03:04:05.000Z",
            message: { role: "assistant", content: [{ type: "toolCall", name: "bash" }, { type: "text", text: long }] },
          },
          children: [],
        },
      ],
      null,
    )

    expect(tree.entries[0].preview.length).toBeLessThanOrEqual(120)
    expect(tree.entries[0].preview.startsWith("xxx")).toBe(true)
  })

  test("an entry with no message keeps its kind and has no role", () => {
    const tree = projectSessionTree(
      [
        {
          entry: { id: "entry-1", parentId: null, type: "compaction", timestamp: "2026-01-02T03:04:05.000Z" },
          children: [],
        },
      ],
      null,
    )

    expect(tree.entries[0]).toMatchObject({ kind: "compaction", role: null, preview: "compaction" })
    expect(tree.entries[0].at).toBe(Date.parse("2026-01-02T03:04:05.000Z"))
  })
})
