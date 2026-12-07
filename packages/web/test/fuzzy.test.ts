import { describe, expect, test } from "bun:test"
import { fuzzyFilter, fuzzyMatch } from "../src/fuzzy"

/**
 * The same cases the terminal satisfies (`pi-tui/test/fuzzy.test.ts`), because
 * the port is only useful if its rankings are the terminal's rankings.
 */
describe("fuzzyMatch", () => {
  test("empty query matches everything with score 0", () => {
    expect(fuzzyMatch("", "anything")).toEqual({ matches: true, score: 0 })
  })

  test("query longer than text does not match", () => {
    expect(fuzzyMatch("longquery", "short").matches).toBe(false)
  })

  test("exact match has a good score", () => {
    const result = fuzzyMatch("test", "test")
    expect(result.matches).toBe(true)
    expect(result.score).toBeLessThan(0)
  })

  test("characters must appear in order", () => {
    expect(fuzzyMatch("abc", "aXbXc").matches).toBe(true)
    expect(fuzzyMatch("abc", "cba").matches).toBe(false)
  })

  test("matching is case insensitive", () => {
    expect(fuzzyMatch("ABC", "abc").matches).toBe(true)
    expect(fuzzyMatch("abc", "ABC").matches).toBe(true)
  })

  test("consecutive matches score better than scattered matches", () => {
    const consecutive = fuzzyMatch("foo", "foobar")
    const scattered = fuzzyMatch("foo", "f_o_o_bar")
    expect(consecutive.matches).toBe(true)
    expect(scattered.matches).toBe(true)
    expect(consecutive.score).toBeLessThan(scattered.score)
  })

  test("word boundary matches score better", () => {
    const atBoundary = fuzzyMatch("fb", "foo-bar")
    const notAtBoundary = fuzzyMatch("fb", "afbx")
    expect(atBoundary.matches).toBe(true)
    expect(notAtBoundary.matches).toBe(true)
    expect(atBoundary.score).toBeLessThan(notAtBoundary.score)
  })

  test("scores a contiguous occurrence instead of an earlier scattered alignment", () => {
    const opus = fuzzyMatch("opus", "openrouter openrouter/anthropic/claude-opus-4.1")
    const sonnet = fuzzyMatch("opus", "openrouter openrouter/anthropic/claude-sonnet-4.5")
    const gptOss = fuzzyMatch("opus", "openrouter openrouter/openai/gpt-oss-120b")
    expect(opus.score).toBeLessThan(sonnet.score)
    expect(opus.score).toBeLessThan(gptOss.score)
  })

  test("uses the best contiguous occurrence, not the first", () => {
    const embeddedFirst = fuzzyMatch("opus", "xxopus opus")
    const boundaryOnly = fuzzyMatch("opus", "xxxxxx opus")
    expect(embeddedFirst.score).toBe(boundaryOnly.score)
  })

  test("matches swapped alpha numeric tokens", () => {
    expect(fuzzyMatch("codex52", "gpt-5.2-codex").matches).toBe(true)
  })
})

describe("fuzzyFilter", () => {
  test("empty query returns all items unchanged", () => {
    const items = ["apple", "banana", "cherry"]
    expect(fuzzyFilter(items, "", (item) => item)).toEqual(items)
  })

  test("filters out non-matching items", () => {
    const items = ["apple", "banana", "cherry"]
    const result = fuzzyFilter(items, "an", (item) => item)
    expect(result).toContain("banana")
    expect(result).not.toContain("apple")
    expect(result).not.toContain("cherry")
  })

  test("sorts results by match quality", () => {
    const items = ["a_p_p", "app", "application"]
    expect(fuzzyFilter(items, "app", (item) => item)[0]).toBe("app")
  })

  test("prioritizes exact matches over longer prefix matches", () => {
    expect(fuzzyFilter(["clone", "cl"], "cl", (item) => item)).toEqual(["cl", "clone"])
  })

  test("works with a custom text function", () => {
    const items = [
      { name: "foo", id: 1 },
      { name: "bar", id: 2 },
      { name: "foobar", id: 3 },
    ]
    const result = fuzzyFilter(items, "foo", (item) => item.name)
    expect(result.map((item) => item.name)).toEqual(["foo", "foobar"])
  })

  test("ranks a model containing the query above models matching a shared provider prefix", () => {
    const items = [
      "radius radius/gpt-5.4 radius gpt-5.4 GPT 5.4",
      "radius radius/agentic radius agentic Agentic",
      "radius radius/gpt-6-sol radius gpt-6-sol GPT 6 Sol",
      "radius radius/gpt-6-astra radius gpt-6-astra GPT 6 Astra",
    ]
    expect(fuzzyFilter(items, "astra", (item) => item)[0]).toBe(items[3]!)
  })

  test("matches slash-separated provider/model queries against reordered text", () => {
    const item = { id: "gpt-5.5", provider: "openai-codex" }
    expect(fuzzyFilter([item], "openai-codex/gpt-5.5", (model) => `${model.id} ${model.provider}`)).toEqual([item])
  })
})
