import { describe, expect, test } from "bun:test"
import { LIFECYCLE_COMMAND, createCommandContextRelay } from "../src/command-context"

interface Harness {
  relay: ReturnType<typeof createCommandContextRelay>
  /** Every prompt the extension asked pi to run. */
  prompts: Array<{ text: string; expandPromptTemplates: boolean }>
  /** pi's command handler body, with the command context pi would hand it. */
  dispatch(command: unknown): Promise<void>
  /** Make pi refuse the prompt outright. */
  refuse: boolean
  /** What the command context records. */
  calls: string[]
}

/**
 * Session control lives on pi's command context, which pi hands only to a
 * registered command's handler. The relay asks pi to run our command and parks
 * the work until the handler arrives.
 */
function createHarness(): Harness {
  const prompts: Harness["prompts"] = []
  const calls: string[] = []
  const harness = { prompts, calls, refuse: false } as Harness

  const relay = createCommandContextRelay({
    sendUserMessage(text, options) {
      if (harness.refuse) throw new Error("pi is not ready")
      prompts.push({ text, expandPromptTemplates: options.expandPromptTemplates })
    },
  })

  harness.relay = relay
  harness.dispatch = (command) => relay.handle(command as never)
  return harness
}

describe("session control needs pi's command context", () => {
  test("the relay runs the extension's own command with prompt expansion, so pi dispatches it", async () => {
    const harness = createHarness()
    const ran = harness.relay.run(async () => "value")

    expect(harness.prompts).toEqual([{ text: `/${LIFECYCLE_COMMAND}`, expandPromptTemplates: true }])

    await harness.dispatch({ newSession: async () => ({ cancelled: false }) })
    expect(await ran).toBe("value")
  })

  test("the work runs against the command context pi hands its handler", async () => {
    const harness = createHarness()
    const ran = harness.relay.run(async (command) => {
      const result = await command.newSession()
      harness.calls.push(`newSession cancelled=${result.cancelled}`)
      return result
    })

    await harness.dispatch({ newSession: async () => ({ cancelled: true }) })
    expect(await ran).toEqual({ cancelled: true })
    expect(harness.calls).toEqual(["newSession cancelled=true"])
  })

  test("pi rejecting the action rejects the browser's request", async () => {
    const harness = createHarness()
    const ran = harness.relay.run(async (command) => command.navigateTree("entry-4"))

    await harness.dispatch({
      navigateTree: async () => {
        throw new Error("a run is active")
      },
    })

    await expect(ran).rejects.toThrow("a run is active")
  })

  test("a command invoked with nothing waiting is a no-op, as a terminal-typed one is", async () => {
    const harness = createHarness()
    await harness.dispatch({ newSession: async () => ({ cancelled: false }) })
    expect(harness.calls).toEqual([])
  })

  test("a prompt pi refuses leaves nothing parked behind", async () => {
    const harness = createHarness()
    harness.refuse = true

    await expect(harness.relay.run(async () => "never")).rejects.toThrow("pi is not ready")

    // Nothing is waiting for the next command dispatch.
    harness.refuse = false
    await harness.dispatch({ newSession: async () => ({ cancelled: false }) })
    expect(harness.prompts).toEqual([])
  })

  test("two requests in a row each keep their own work", async () => {
    const harness = createHarness()
    const first = harness.relay.run(async () => "first")
    await harness.dispatch({ newSession: async () => ({ cancelled: false }) })
    expect(await first).toBe("first")

    const second = harness.relay.run(async () => "second")
    await harness.dispatch({ newSession: async () => ({ cancelled: false }) })
    expect(await second).toBe("second")
  })
})
