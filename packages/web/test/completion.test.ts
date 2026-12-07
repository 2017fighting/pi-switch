import { describe, expect, test } from "bun:test"
import type { CompletionCommand, CompletionList } from "@piswitch/protocol"
import {
  applyCommand,
  applyCompletionList,
  applyFileItem,
  commandItems,
  commandRefusal,
  completionListRequest,
  completionQueryRequest,
  detectTrigger,
  forgetCompletion,
  matchCommands,
  type InstanceCompletion,
} from "../src/completion"

/** The commands the terminal's own skill-filter tests use. */
const commands: CompletionCommand[] = [
  {
    name: "skill:deep-research",
    kind: "skill",
    description: "Multi-agent deep research",
    available: true,
  },
  {
    name: "skill:research-idea",
    kind: "skill",
    description: "Refine a raw idea into a falsifiable seed",
    available: true,
  },
  { name: "skill:to-sidecar", kind: "skill", description: "Route work to a sidecar", available: true },
  { name: "skill:brainstorm", kind: "skill", description: "Generate ideas", available: true },
  { name: "model", kind: "builtin", description: "Select model (opens selector UI)", argumentHint: "<provider/model>", available: true },
  { name: "login", kind: "builtin", description: "Interactive provider auth", available: false },
]

function names(items: Array<{ value: string }>): string[] {
  return items.map((item) => item.value)
}

describe("the `/` trigger", () => {
  test("it fires at the start of a line, before the first space", () => {
    expect(detectTrigger("/mod", 4)).toEqual({ kind: "command", start: 0, prefix: "/mod" })
    expect(detectTrigger("  /mod", 6)).toEqual({ kind: "command", start: 2, prefix: "/mod" })
  })

  test("it does not fire once a space has been typed (no argument completion in v1)", () => {
    expect(detectTrigger("/model son", 10)).toBeUndefined()
  })

  test("it does not fire away from the start of the line", () => {
    expect(detectTrigger("run /mod", 8)).toBeUndefined()
    expect(detectTrigger("hello\n/mod", 10)).toEqual({ kind: "command", start: 6, prefix: "/mod" })
  })
})

describe("the `@` trigger", () => {
  test("it fires anywhere in the line", () => {
    expect(detectTrigger("look at @src/ma", 15)).toEqual({
      kind: "file",
      start: 8,
      prefix: "src/ma",
      quoted: false,
    })
  })

  test("a bare `@` asks for the top of the working directory", () => {
    expect(detectTrigger("@", 1)).toEqual({ kind: "file", start: 0, prefix: "", quoted: false })
  })

  test("a quoted path keeps its quoting", () => {
    expect(detectTrigger('see @"my dir/fi', 15)).toEqual({
      kind: "file",
      start: 4,
      prefix: "my dir/fi",
      quoted: true,
    })
  })

  test("an @ inside a word is an email, not a trigger", () => {
    expect(detectTrigger("mail a@b", 8)).toBeUndefined()
  })
})

describe("matching commands", () => {
  test("skills match on their bare name first, then on the full name", () => {
    const items = matchCommands(commands, "idea")
    expect(items[0]?.value).toBe("skill:research-idea")
    expect(names(items).indexOf("skill:deep-research")).toBeGreaterThan(names(items).indexOf("skill:research-idea"))
  })

  test("ordinary commands keep matching", () => {
    expect(names(matchCommands(commands, "mod"))).toContain("model")
  })

  test("typing the skill prefix lists every skill", () => {
    expect(names(matchCommands(commands, "skill")).filter((name) => name.startsWith("skill:"))).toEqual([
      "skill:deep-research",
      "skill:research-idea",
      "skill:to-sidecar",
      "skill:brainstorm",
    ])
  })

  test("an explicit and a fuzzy skill prefix both work", () => {
    expect(names(matchCommands(commands, "skill:side"))).toContain("skill:to-sidecar")
    expect(names(matchCommands(commands, "skbra"))).toContain("skill:brainstorm")
  })

  test("an argument hint is shown in front of the description, as the terminal does", () => {
    expect(commandItems(commands).find((item) => item.value === "model")?.description).toBe(
      "<provider/model> — Select model (opens selector UI)",
    )
  })
})

describe("applying a completion", () => {
  test("a command keeps leading whitespace and leaves a trailing space", () => {
    const trigger = detectTrigger("  /mod", 6)
    if (trigger?.kind !== "command") throw new Error("expected a command trigger")
    expect(applyCommand("  /mod", 6, trigger, { value: "model", label: "model" })).toEqual({
      text: "  /model ",
      caret: 9,
    })
  })

  test("a file appends a space, and a directory does not so it can be drilled into", () => {
    const fileTrigger = detectTrigger("look at @src/ma", 15)
    if (fileTrigger?.kind !== "file") throw new Error("expected a file trigger")
    expect(
      applyFileItem("look at @src/ma", 15, fileTrigger, {
        path: "src/main.ts",
        label: "main.ts",
        isDirectory: false,
      }),
    ).toEqual({ text: "look at @src/main.ts ", caret: 21 })

    expect(
      applyFileItem("look at @src/ma", 15, fileTrigger, { path: "src", label: "src/", isDirectory: true }),
    ).toEqual({ text: "look at @src/", caret: 13 })
  })

  test("a path that needs quotes is quoted, cursor before the closing quote for a directory", () => {
    const trigger = detectTrigger("see @my", 7)
    if (trigger?.kind !== "file") throw new Error("expected a file trigger")
    expect(
      applyFileItem("see @my", 7, trigger, { path: "my dir", label: "my dir/", isDirectory: true }),
    ).toEqual({ text: 'see @"my dir/"', caret: 13 })
  })
})

describe("refusing a command the browser does not recognise", () => {
  test("an unknown name is refused with the reason and left in place", () => {
    const reason = commandRefusal("/frobnicate now", commands)
    expect(reason).toContain("/frobnicate")
    expect(reason).toContain("terminal-only")
  })

  test("a built-in this PiSwitch cannot run is refused with the extension's reason", () => {
    const reason = commandRefusal("/login github", commands)
    expect(reason).toContain("/login")
    expect(reason).toContain("Interactive provider auth")
  })

  test("a recognised, available command and ordinary prose are not refused", () => {
    expect(commandRefusal("/model sonnet", commands)).toBeUndefined()
    expect(commandRefusal("explain the login flow", commands)).toBeUndefined()
    expect(commandRefusal("/model", [])).toBeUndefined()
  })
})

describe("the completion frames", () => {
  test("a list request names the instance and a query names the prefix", () => {
    expect(completionListRequest("instance-1")).toEqual({
      v: 1,
      type: "completion.list",
      instanceId: "instance-1",
    })
    expect(completionQueryRequest("instance-1", "q1", "src/ma")).toEqual({
      v: 1,
      type: "completion.query",
      instanceId: "instance-1",
      requestId: "q1",
      prefix: "src/ma",
    })
  })
})

describe("the per-instance list cache", () => {
  const frame = (seq: number, name = "model"): CompletionList => ({
    v: 1,
    type: "completion.list",
    seq,
    instanceId: "instance-1",
    commands: [{ name, kind: "builtin", description: "A command", available: true }],
    models: [{ provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" }],
    thinkingLevels: ["low", "high"],
  })

  test("a stale list is dropped by its seq", () => {
    const current: InstanceCompletion = applyCompletionList(undefined, frame(7))
    expect(applyCompletionList(current, frame(6, "older"))).toBe(current)
    expect(applyCompletionList(current, frame(7, "same"))).toBe(current)
    expect(applyCompletionList(current, frame(8, "newer"))?.commands[0]?.name).toBe("newer")
  })

  test("dropping an instance drops only its lists", () => {
    const cache = { "instance-1": applyCompletionList(undefined, frame(1)), "instance-2": applyCompletionList(undefined, frame(2)) }
    expect(forgetCompletion(cache, "instance-1")).toEqual({ "instance-2": cache["instance-2"]! })
  })
})
