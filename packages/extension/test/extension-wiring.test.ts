import { describe, expect, test } from "bun:test"
import piSwitch from "../src/index"

/** Captures the subscriptions the factory makes without starting pi. */
function subscriptions(): string[] {
  const subscribed: string[] = []
  const fakePi = {
    on(event: string, _handler: unknown) {
      subscribed.push(event)
      return () => {}
    },
    getSessionName: () => "refactor-wire",
  }
  piSwitch(fakePi as never)
  return subscribed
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
