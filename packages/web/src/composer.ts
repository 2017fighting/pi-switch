import {
  PROTOCOL_VERSION,
  type CmdAbortRequest,
  type CmdPromptRequest,
  type PromptDisposition,
  type StreamingBehavior,
} from "@piswitch/protocol"

/** What the user chose to do with the text currently in the composer. */
export type ComposerAction = "send" | "steer" | "followUp"

export interface ComposerActionSpec {
  action: ComposerAction
  label: string
}

/**
 * An idle instance can only start a run; a streaming one can be steered or have
 * a message queued behind it. The browser knows which from `session.run`.
 */
export function composerActions(streaming: boolean): ComposerActionSpec[] {
  if (!streaming) return [{ action: "send", label: "Send" }]
  return [
    { action: "steer", label: "Steer" },
    { action: "followUp", label: "Queue follow-up" },
  ]
}

export function streamingBehaviorFor(action: ComposerAction): StreamingBehavior | undefined {
  if (action === "steer") return "steer"
  if (action === "followUp") return "followUp"
  return undefined
}

export function promptRequest(
  instanceId: string,
  requestId: string,
  text: string,
  action: ComposerAction,
): CmdPromptRequest {
  const behavior = streamingBehaviorFor(action)
  return {
    v: PROTOCOL_VERSION,
    type: "cmd.prompt",
    instanceId,
    requestId,
    text,
    expand: true,
    ...(behavior ? { streamingBehavior: behavior } : {}),
  }
}

export function abortRequest(instanceId: string, requestId: string): CmdAbortRequest {
  return { v: PROTOCOL_VERSION, type: "cmd.abort", instanceId, requestId }
}

export function dispositionLabel(disposition: PromptDisposition): string {
  if (disposition === "started") return "Started"
  if (disposition === "queued") return "Queued"
  return "Handled by pi"
}

export function commandErrorLabel(code: string): string {
  if (code === "instance_not_found") return "This instance is no longer live."
  if (code === "session_target_missing") return "Nothing was chosen, so pi was left alone."
  if (code === "session_failed") return "pi could not run that on the terminal."
  if (code === "session_list_failed") return "The session list could not be read on the terminal."
  if (code === "session_tree_failed") return "The session tree could not be read on the terminal."
  return `The command failed (${code}).`
}
