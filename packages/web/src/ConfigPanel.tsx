import { useState } from "react"
import type { ConfigAction, InstanceView } from "@piswitch/protocol"
import type { InstanceCompletion } from "./completion"
import { configNotice, modelOptions, thinkingOptions, type ConfigState } from "./config"

export interface ConfigPanelProps {
  instance: InstanceView
  completion: InstanceCompletion | undefined
  state: ConfigState | undefined
  onRun(action: ConfigAction, extra: { value?: string; instructions?: string }): void
}

/**
 * The everyday configuration a person reaches for on a phone (#25): model,
 * thinking level, compaction, the instance name and a read-only settings
 * readout. It sits beside the transcript so changing a setting never hides the
 * conversation it applies to.
 */
export function ConfigPanel({ instance, completion, state, onRun }: ConfigPanelProps) {
  const [name, setName] = useState(instance.name)
  const [instructions, setInstructions] = useState("")
  const models = modelOptions(completion)
  const levels = thinkingOptions(completion)
  const settings = state?.settings

  return (
    <details className="config-panel">
      <summary className="config-summary">
        Controls
        {state ? <span className="config-hint">{configNotice(state.model ?? state.thinking ?? state.name)}</span> : null}
      </summary>

      <div className="config-body">
        <label className="config-field">
          <span>Model</span>
          <select
            value={instance.model ?? ""}
            disabled={models.length === 0}
            onChange={(event) => onRun("model", { value: event.currentTarget.value })}
          >
            {instance.model ? <option value={instance.model}>{instance.model}</option> : null}
            {models
              .filter((option) => option.value !== instance.model)
              .map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
          </select>
        </label>

        <label className="config-field">
          <span>Thinking</span>
          <select
            disabled={levels.length === 0}
            onChange={(event) => onRun("thinking", { value: event.currentTarget.value })}
            defaultValue=""
          >
            <option value="" disabled>
              choose a level
            </option>
            {levels.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
        </label>

        <form
          className="config-field"
          onSubmit={(event) => {
            event.preventDefault()
            if (name.trim()) onRun("name", { value: name.trim() })
          }}
        >
          <span>Name</span>
          <span className="config-inline">
            <input value={name} onChange={(event) => setName(event.currentTarget.value)} aria-label="Instance name" />
            <button type="submit" disabled={!name.trim() || name.trim() === instance.name}>
              Rename
            </button>
          </span>
        </form>

        <form
          className="config-field"
          onSubmit={(event) => {
            event.preventDefault()
            onRun("compact", instructions.trim() ? { instructions: instructions.trim() } : {})
            setInstructions("")
          }}
        >
          <span>Compact</span>
          <span className="config-inline">
            <input
              value={instructions}
              placeholder="optional focus"
              onChange={(event) => setInstructions(event.currentTarget.value)}
              aria-label="Compaction instructions"
            />
            <button type="submit">Compact</button>
          </span>
        </form>

        <div className="config-field">
          <span>Settings</span>
          <span className="config-inline">
            <button type="button" onClick={() => onRun("settings", {})}>
              Show
            </button>
            <span className="config-hint">read-only</span>
          </span>
        </div>

        {settings?.settingsText ? <pre className="config-settings">{settings.settingsText}</pre> : null}
      </div>
    </details>
  )
}
