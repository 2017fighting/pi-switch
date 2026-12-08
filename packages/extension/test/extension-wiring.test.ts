import { describe, expect, test } from "bun:test"
import piSwitch from "../src/index"
import { LIFECYCLE_COMMAND } from "../src/command-context"
import { MACHINE_COMMAND } from "../src/machine"
import { PISWITCH_COMMAND } from "../src/setup"

interface FakePi {
  subscribed: string[]
  commands: Array<{ name: string; description?: string; handler: unknown }>
}

/** Captures the subscriptions and registrations the factory makes without starting pi. */
function fakePi(): FakePi {
  const fake: FakePi = { subscribed: [], commands: [] }
  const pi = {
    on(event: string, _handler: unknown) {
      fake.subscribed.push(event)
      return () => {}
    },
    registerCommand(name: string, options: { description?: string; handler: unknown }) {
      fake.commands.push({ name, description: options.description, handler: options.handler })
    },
    sendUserMessage() {},
    getSessionName: () => "refactor-wire",
  }
  piSwitch(pi as never)
  return fake
}

function subscriptions(): string[] {
  return fakePi().subscribed
}

describe("the extension's event wiring", () => {
  test("it subscribes to the events it can project", () => {
    const subscribed = subscriptions()
    for (const event of [
      "message_update",
      "message_end",
      "tool_execution_start",
      "tool_execution_update",
      "tool_execution_end",
      "agent_start",
      "agent_end",
      "agent_settled",
      "session_before_compact",
      "session_compact",
      "session_compact_failed",
      "thinking_level_select",
      "input",
    ]) {
      expect(subscribed).toContain(event)
    }
  })

  test("retry chatter, bash updates and raw session-info changes are not projected here", () => {
    const subscribed = subscriptions()
    for (const event of [
      "auto_retry_start",
      "auto_retry_end",
      "summarization_retry_scheduled",
      "bash_execution_update",
    ]) {
      expect(subscribed).not.toContain(event)
    }

    // A session rename is instance.updated, never a session event.
    expect(subscribed).toContain("session_info_changed")
    expect(subscribed).not.toContain("session.info_changed")
  })
})

describe("the lifecycle command pi has to hand session control through", () => {
  test("it is registered at load, once, and says what it is", () => {
    const commands = fakePi().commands
    const lifecycle = commands.filter((command) => command.name === LIFECYCLE_COMMAND)

    expect(lifecycle).toHaveLength(1)
    expect(lifecycle[0].description).toContain("PiSwitch")
    expect(typeof lifecycle[0].handler).toBe("function")
  })

  test("no other terminal command is registered for the browser's commands", () => {
    // The seven lifecycle actions are wire commands, never prompt text; only
    // the relay command and local machine/setup commands are registered.
    expect(fakePi().commands.map((command) => command.name)).toEqual([
      LIFECYCLE_COMMAND,
      MACHINE_COMMAND,
      PISWITCH_COMMAND,
    ])
  })

  test("the machine's own rename is the one terminal command that is not a wire command", () => {
    const machine = fakePi().commands.filter((command) => command.name === MACHINE_COMMAND)
    expect(machine).toHaveLength(1)
    expect(machine[0].description).toContain("machine")
    expect(typeof machine[0].handler).toBe("function")
  })

  test("the setup and status command is registered once with a clear description", () => {
    const setup = fakePi().commands.filter((command) => command.name === PISWITCH_COMMAND)
    expect(setup).toHaveLength(1)
    expect(setup[0].description).toContain("PiSwitch")
    expect(typeof setup[0].handler).toBe("function")
  })
})
