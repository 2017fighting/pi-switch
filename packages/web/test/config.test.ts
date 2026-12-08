import { describe, expect, test } from "bun:test"
import { PROTOCOL_VERSION } from "@piswitch/protocol"
import { applyConfigResult, configNotice, modelOptions, thinkingOptions } from "../src/config"
import { applyCompletionList, type InstanceCompletion } from "../src/completion"

const completion: InstanceCompletion = {
  seq: 1,
  commands: [],
  models: [
    { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" },
    { provider: "openai", id: "gpt-5", name: "" },
  ],
  thinkingLevels: ["off", "low", "high"],
}

function result(overrides: Record<string, unknown> = {}) {
  return {
    v: PROTOCOL_VERSION,
    type: "res.config" as const,
    instanceId: "instance-1",
    requestId: "r1",
    action: "model" as const,
    ok: true,
    ...overrides,
  }
}

describe("the configuration panel's data", () => {
  test("models become provider/id options, labelled by name and sorted", () => {
    expect(modelOptions(completion)).toEqual([
      { value: "anthropic/claude-sonnet-4", label: "Claude Sonnet 4" },
      { value: "openai/gpt-5", label: "gpt-5" },
    ])
  })

  test("no lists yet means no options, not a crash", () => {
    expect(modelOptions(undefined)).toEqual([])
    expect(thinkingOptions(undefined)).toEqual([])
  })

  test("each outcome is kept per action, so a stale model notice does not overwrite a rename", () => {
    const first = applyConfigResult({}, result({ action: "model", value: "anthropic/claude-sonnet-4" }))
    const second = applyConfigResult(first, result({ action: "name", value: "renamed" }))
    expect(second.model?.value).toBe("anthropic/claude-sonnet-4")
    expect(second.name?.value).toBe("renamed")
  })

  test("a refusal keeps its reason", () => {
    const state = applyConfigResult({}, result({ action: "thinking", ok: false, error: "thinking_level_rejected" }))
    expect(configNotice(state.thinking)).toBe("refused: thinking level rejected")
  })

  test("a success names what changed", () => {
    expect(configNotice(applyConfigResult({}, result({ action: "model", value: "anthropic/claude-sonnet-4" })).model)).toBe(
      "model is now anthropic/claude-sonnet-4",
    )
    expect(configNotice(applyConfigResult({}, result({ action: "compact" })).compact)).toBe("compaction started")
    expect(configNotice(undefined)).toBeUndefined()
  })

  test("a settings readout is carried through untouched for the panel to render", () => {
    const state = applyConfigResult({}, result({ action: "settings", settingsText: '{\n  "apiKey": "[redacted]"\n}\n' }))
    expect(state.settings?.settingsText).toContain("[redacted]")
  })

  test("completion lists preserve currentModel and currentThinkingLevel", () => {
    const applied = applyCompletionList(undefined, {
      v: PROTOCOL_VERSION,
      type: "completion.list",
      seq: 2,
      instanceId: "instance-1",
      commands: [],
      models: completion.models,
      thinkingLevels: completion.thinkingLevels,
      currentModel: "anthropic/claude-sonnet-4",
      currentThinkingLevel: "high",
    })
    expect(applied.currentModel).toBe("anthropic/claude-sonnet-4")
    expect(applied.currentThinkingLevel).toBe("high")
  })
})
