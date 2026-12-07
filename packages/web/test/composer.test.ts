import { describe, expect, test } from "bun:test"
import {
  abortRequest,
  composerActions,
  commandErrorLabel,
  dispositionLabel,
  promptRequest,
} from "../src/composer"

describe("the composer's actions follow the run", () => {
  test("an idle instance offers a plain send", () => {
    expect(composerActions(false)).toEqual([{ action: "send", label: "Send" }])
  })

  test("a streaming instance offers steer and follow-up", () => {
    expect(composerActions(true).map((spec) => spec.action)).toEqual(["steer", "followUp"])
    expect(composerActions(true).map((spec) => spec.label)).toEqual(["Steer", "Queue follow-up"])
  })
})

describe("the prompt frame", () => {
  test("an idle send omits the streaming behavior", () => {
    expect(promptRequest("instance-1", "r1", "run the tests", "send")).toEqual({
      v: 1,
      type: "cmd.prompt",
      instanceId: "instance-1",
      requestId: "r1",
      text: "run the tests",
      expand: true,
    })
  })

  test("a streaming send names steer or follow-up", () => {
    expect(promptRequest("instance-1", "r2", "left a bit", "steer")).toMatchObject({ streamingBehavior: "steer" })
    expect(promptRequest("instance-1", "r3", "then this", "followUp")).toMatchObject({
      streamingBehavior: "followUp",
    })
  })

  test("abort is its own correlated request", () => {
    expect(abortRequest("instance-1", "a1")).toEqual({
      v: 1,
      type: "cmd.abort",
      instanceId: "instance-1",
      requestId: "a1",
    })
  })
})

describe("command feedback", () => {
  test("the disposition tells started from queued", () => {
    expect(dispositionLabel("started")).toBe("Started")
    expect(dispositionLabel("queued")).toBe("Queued")
    expect(dispositionLabel("handled")).toBe("Handled by pi")
  })

  test("a vanished instance is named plainly", () => {
    expect(commandErrorLabel("instance_not_found")).toBe("This instance is no longer live.")
    expect(commandErrorLabel("prompt_failed")).toContain("prompt_failed")
  })

  test("a session command that failed says which part of it failed", () => {
    expect(commandErrorLabel("session_target_missing")).toContain("Nothing was chosen")
    expect(commandErrorLabel("session_failed")).toContain("pi could not")
    expect(commandErrorLabel("session_list_failed")).toContain("session list")
    expect(commandErrorLabel("session_tree_failed")).toContain("session tree")
  })
})
