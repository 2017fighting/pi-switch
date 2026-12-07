import type { ConfigAction, ResConfig, ResInfo } from "@piswitch/protocol"
import type { InstanceCompletion } from "./completion"

/** The last outcome of one configuration command, as the panel shows it. */
export interface ConfigOutcome {
  action: ConfigAction
  ok: boolean
  error?: string
  value?: string
  settingsText?: string
}

export type ConfigState = Partial<Record<ConfigAction, ConfigOutcome>>

/** A model choice carries `provider/id`; the panel shows the id. */
export interface ConfigOption {
  value: string
  label: string
}

/**
 * The models a browser may pick, from the list the extension pushed. Sorted so
 * the panel does not reshuffle every time the list is refreshed.
 */
export function modelOptions(completion: InstanceCompletion | undefined): ConfigOption[] {
  if (!completion) return []
  return [...completion.models]
    .map((model) => ({
      value: `${model.provider}/${model.id}`,
      label: model.name?.trim() || model.id,
    }))
    .sort((left, right) => left.label.localeCompare(right.label))
}

export function thinkingOptions(completion: InstanceCompletion | undefined): string[] {
  return completion ? [...completion.thinkingLevels] : []
}

/** Apply one outcome, keeping the last result per action. */
export function applyConfigResult(current: ConfigState, frame: ResConfig): ConfigState {
  const outcome: ConfigOutcome = {
    action: frame.action,
    ok: frame.ok,
    ...(frame.error !== undefined ? { error: frame.error } : {}),
    ...(frame.value !== undefined ? { value: frame.value } : {}),
    ...(frame.settingsText !== undefined ? { settingsText: frame.settingsText } : {}),
  }
  return { ...current, [frame.action]: outcome }
}

/**
 * What to tell the person, in words. A refusal names the reason the extension
 * gave; the panel never invents one.
 */
export function configNotice(outcome: ConfigOutcome | undefined): string | undefined {
  if (!outcome) return undefined
  if (!outcome.ok) return outcome.error ? `refused: ${outcome.error.replaceAll("_", " ")}` : "refused"
  switch (outcome.action) {
    case "model":
      return outcome.value ? `model is now ${outcome.value}` : "model changed"
    case "thinking":
      return "thinking level changed"
    case "name":
      return outcome.value ? `named "${outcome.value}"` : "renamed"
    case "compact":
      return "compaction started"
    case "settings":
      return "settings loaded"
  }
}

/** The last information readout (#26): session statistics or an export. */
export interface InfoState {
  text?: string
  filename?: string
  error?: string
}

export function applyInfoResult(frame: ResInfo): InfoState {
  return {
    ...(frame.text !== undefined ? { text: frame.text } : {}),
    ...(frame.filename !== undefined ? { filename: frame.filename } : {}),
    ...(frame.error !== undefined ? { error: frame.error } : {}),
  }
}

/** Hand an exported document to the browser as a download. */
export function downloadHtml(filename: string, html: string): void {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  anchor.rel = "noopener"
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}
