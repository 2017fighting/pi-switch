import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { CompletionCommand, Envelope } from "@piswitch/protocol"
import { BUILTIN_COMMANDS } from "../src/builtins"
import {
  CompletionBridge,
  fdArgs,
  parseFdOutput,
  rankFiles,
  supportedThinkingLevels,
  walkFiles,
  type FileWalk,
} from "../src/completion"

interface Harness {
  bridge: CompletionBridge
  frames: Envelope[]
  walks: Array<{ cwd: string; prefix: string }>
  setCommands(commands: CompletionCommand[]): void
  listEvent(): Envelope
  results(): Envelope[]
}

function createHarness(walk: FileWalk = { items: [], truncated: false }): Harness {
  const frames: Envelope[] = []
  const walks: Array<{ cwd: string; prefix: string }> = []
  let discovered: CompletionCommand[] = [
    { name: "review", kind: "extension", description: "Review the working tree", available: true },
    { name: "release-notes", kind: "prompt", description: "Draft release notes", available: true },
    { name: "skill:deep-research", kind: "skill", description: "Multi-agent deep research", available: true },
  ]

  const bridge = new CompletionBridge({
    source: {
      commands: () => discovered,
      models: () => [{ provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" }],
      thinkingLevels: () => ["off", "low", "high"],
      cwd: () => "/home/dev/project",
    },
    send: (frame) => frames.push(frame as Envelope),
    walk: async (cwd, prefix) => {
      walks.push({ cwd, prefix })
      return walk
    },
  })

  return {
    bridge,
    frames,
    walks,
    setCommands: (commands) => {
      discovered = commands
    },
    listEvent: () => {
      const event = frames.filter((frame) => frame.type === "completion.list").at(-1)
      if (!event) throw new Error("no completion.list was sent")
      return event
    },
    results: () => frames.filter((frame) => frame.type === "completion.results"),
  }
}

describe("pi's built-in inventory", () => {
  test("the 18 mapped and the 7 refused ones are offered, the two easter eggs are not", () => {
    const mapped = [
      "new",
      "model",
      "thinking",
      "compact",
      "name",
      "tree",
      "resume",
      "fork",
      "clone",
      "export",
      "settings",
      "session",
      "reload",
      "quit",
    ]
    const refused = [
      "login",
      "logout",
      "trust",
      "copy",
      "debug",
      "bug",
      "scoped-models",
      // #26: no extension API for the content or the side effect.
      "share",
      "import",
      "changelog",
      "hotkeys",
    ]

    expect(BUILTIN_COMMANDS).toHaveLength(mapped.length + refused.length)
    expect(BUILTIN_COMMANDS.filter((command) => command.available).map((command) => command.name).sort()).toEqual(
      [...mapped].sort(),
    )
    expect(
      BUILTIN_COMMANDS.filter((command) => !command.available).map((command) => command.name).sort(),
    ).toEqual([...refused].sort())
    expect(BUILTIN_COMMANDS.map((command) => command.name)).not.toContain("arminsayshi")
    expect(BUILTIN_COMMANDS.map((command) => command.name)).not.toContain("dementedelves")
  })

  test("every built-in is kind builtin, unique, described, and a refused one says why", () => {
    expect(BUILTIN_COMMANDS.every((command) => command.kind === "builtin")).toBe(true)
    expect(new Set(BUILTIN_COMMANDS.map((command) => command.name)).size).toBe(BUILTIN_COMMANDS.length)
    expect(BUILTIN_COMMANDS.every((command) => command.description.length > 0)).toBe(true)
    const login = BUILTIN_COMMANDS.find((command) => command.name === "login")
    expect(login?.available).toBe(false)
    expect(login?.description).toContain("terminal-only")
  })
})

describe("the pushed lists", () => {
  test("built-ins come first, then pi's discovered commands, with models and thinking levels", () => {
    const harness = createHarness()
    harness.bridge.push()

    const event = harness.listEvent()
    expect(event).toMatchObject({
      v: 1,
      type: "completion.list",
      models: [{ provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" }],
      thinkingLevels: ["off", "low", "high"],
    })

    const commands = event.commands as CompletionCommand[]
    expect(commands.slice(0, BUILTIN_COMMANDS.length)).toEqual([...BUILTIN_COMMANDS])
    expect(commands.slice(BUILTIN_COMMANDS.length).map((command) => [command.name, command.kind])).toEqual([
      ["review", "extension"],
      ["release-notes", "prompt"],
      ["skill:deep-research", "skill"],
    ])
  })

  test("the frame carries no instance id or seq: the server stamps those", () => {
    const harness = createHarness()
    harness.bridge.push()
    expect(harness.listEvent().instanceId).toBeUndefined()
    expect(harness.listEvent().seq).toBeUndefined()
  })

  test("a relayed list request re-reads pi and pushes again", () => {
    const harness = createHarness()
    expect(harness.bridge.handleFrame({ v: 1, type: "completion.list" })).toBe(true)
    expect(harness.frames).toHaveLength(1)

    harness.setCommands([])
    expect(harness.bridge.handleFrame({ v: 1, type: "completion.list" })).toBe(true)
    const commands = harness.listEvent().commands as CompletionCommand[]
    expect(commands).toEqual([...BUILTIN_COMMANDS])
  })
})

describe("the `@` query", () => {
  test("it walks the session cwd and answers with the ranked items", async () => {
    const items = [
      { path: "src/main.ts", label: "main.ts", isDirectory: false },
      { path: "src/lib", label: "lib/", isDirectory: true },
    ]
    const harness = createHarness({ items, truncated: true })

    expect(harness.bridge.handleFrame({ v: 1, type: "completion.query", requestId: "q1", prefix: "src/ma" })).toBe(true)
    await Promise.resolve()

    expect(harness.walks).toEqual([{ cwd: "/home/dev/project", prefix: "src/ma" }])
    expect(harness.results()).toEqual([
      { v: 1, type: "completion.results", requestId: "q1", items, truncated: true },
    ])
  })

  test("a frame the completion bridge does not own is left to the history bridge", () => {
    const harness = createHarness()
    expect(harness.bridge.handleFrame({ v: 1, type: "history.page" })).toBe(false)
    expect(harness.frames).toEqual([])
  })
})

describe("the fd walk", () => {
  const fdFlags = [
    "--type",
    "f",
    "--type",
    "d",
    "--follow",
    "--hidden",
    "--exclude",
    ".git",
    "--exclude",
    ".git/*",
    "--exclude",
    ".git/**",
  ]

  test("it runs fd with the terminal's own flags under the session cwd", () => {
    expect(fdArgs("/home/dev/project", "", 100)).toEqual([
      "--base-directory",
      "/home/dev/project",
      "--max-results",
      "100",
      ...fdFlags,
    ])
  })

  test("a prefix with a separator matches the full path, escaped the way the terminal escapes it", () => {
    expect(fdArgs("/work", "src/ma", 100)).toEqual([
      "--base-directory",
      "/work",
      "--max-results",
      "100",
      ...fdFlags,
      "--full-path",
      "--",
      "src[\\\\/]ma",
    ])
    expect(fdArgs("/work", "a+b", 100).at(-1)).toBe("a\\+b")
  })

  test("fd output names directories with a trailing slash and drops .git", () => {
    const stdout = ["src/", "src/main.ts", "./-config.ts", ".git/", ".git/config", ""].join("\n")
    expect(parseFdOutput(stdout)).toEqual([
      { path: "src/", isDirectory: true },
      { path: "src/main.ts", isDirectory: false },
      { path: "-config.ts", isDirectory: false },
    ])
  })

  test("ranking is the terminal's: best score, then shallowest, then shortest", () => {
    const ranked = rankFiles(
      [
        { path: "src/main.ts", isDirectory: false },
        { path: "main.ts", isDirectory: false },
        { path: "src/", isDirectory: true },
        { path: "docs/", isDirectory: true },
        { path: "docs.txt", isDirectory: false },
      ],
      "main",
    )
    expect(ranked.map((item) => item.path)).toEqual(["main.ts", "src/main.ts"])

    const directories = rankFiles(
      [
        { path: "docs.txt", isDirectory: false },
        { path: "docs/", isDirectory: true },
      ],
      "docs",
    )
    expect(directories.map((item) => item.path)).toEqual(["docs", "docs.txt"])
    expect(directories[0]).toMatchObject({ label: "docs/", isDirectory: true })
  })

  test("the top of the working directory ranks shallow paths and cuts at 20", () => {
    const entries = Array.from({ length: 25 }, (_, index) => ({
      path: index === 0 ? "z.txt" : `deep/${index}.txt`,
      isDirectory: false,
    }))
    const ranked = rankFiles(entries, "")
    expect(ranked).toHaveLength(20)
    expect(ranked[0]?.path).toBe("z.txt")
  })
})

describe("thinking levels", () => {
  test("they are pi's thinking levels clamped to the model's support", () => {
    expect(supportedThinkingLevels(undefined)).toEqual(["off", "minimal", "low", "medium", "high", "xhigh", "max"])
    expect(supportedThinkingLevels({ reasoning: false })).toEqual(["off"])
    expect(supportedThinkingLevels({ reasoning: true })).toEqual(["off", "minimal", "low", "medium", "high"])
    expect(supportedThinkingLevels({ reasoning: true, thinkingLevelMap: { high: null, xhigh: "yes" } })).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "xhigh",
    ])
  })
})

const hasFd = spawnSync("fd", ["--version"], { encoding: "utf-8" }).status === 0

describe("the real fd walk", () => {
  test.skipIf(!hasFd)("it returns the terminal's paths, honouring the hidden and .git rules", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "piswitch-completion-"))
    try {
      await mkdir(join(cwd, "src", "lib"), { recursive: true })
      await mkdir(join(cwd, ".git"), { recursive: true })
      await mkdir(join(cwd, ".config"), { recursive: true })
      await writeFile(join(cwd, "src", "main.ts"), "")
      await writeFile(join(cwd, "src", "lib", "util.ts"), "")
      await writeFile(join(cwd, ".git", "config"), "")
      await writeFile(join(cwd, ".hidden.ts"), "")
      await writeFile(join(cwd, "README.md"), "")

      const walk = await walkFiles(cwd, "")
      const paths = walk.items.map((item) => item.path)
      expect(paths).toContain("src")
      expect(paths).toContain(".hidden.ts")
      expect(paths).toContain(".config")
      expect(paths.some((path) => path.startsWith(".git"))).toBe(false)
      expect(walk.items.find((item) => item.path === "src")?.isDirectory).toBe(true)

      const scoped = await walkFiles(cwd, "src/ma")
      expect(scoped.items[0]?.path).toBe("src/main.ts")
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
