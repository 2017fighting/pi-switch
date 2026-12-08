import { useEffect, useRef, useState } from "react"
import type { ConfigAction, InstanceView } from "@piswitch/protocol"
import type { InstanceCompletion } from "./completion"
import { configNotice, modelOptions, thinkingOptions, type ConfigState, type InfoState } from "./config"

export type ThemePreference = "light dark" | "light" | "dark"

export interface ConfigPanelProps {
  instance: InstanceView
  completion: InstanceCompletion | undefined
  state: ConfigState | undefined
  info: InfoState | undefined
  thinkingLevel?: string | undefined
  theme?: ThemePreference
  onThemeChange?(next: ThemePreference): void
  onRun(action: ConfigAction, extra: { value?: string; instructions?: string }): void
  onInfo(action: "session" | "export"): void
}

/**
 * Header popover for everyday instance controls (model, thinking, rename,
 * compaction, read-only settings/info, HTML export) and theme override, keeping
 * the transcript and composer stage clean as in the prototype.
 */
export function ConfigPanel({
  instance,
  completion,
  state,
  info,
  thinkingLevel,
  theme = "light dark",
  onThemeChange,
  onRun,
  onInfo,
}: ConfigPanelProps) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(instance.name)
  const [instructions, setInstructions] = useState("")
  const anchorRef = useRef<HTMLDivElement>(null)
  const settingsRef = useRef<HTMLPreElement>(null)
  const infoRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    setName(instance.name)
  }, [instance.instanceId, instance.name])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  const models = modelOptions(completion)
  const levels = thinkingOptions(completion)
  const settings = state?.settings
  const latestNotice = state ? configNotice(state.model ?? state.thinking ?? state.name ?? state.compact) : undefined

  useEffect(() => {
    if (open && settings?.settingsText) {
      settingsRef.current?.scrollIntoView({ block: "nearest" })
    }
  }, [open, settings?.settingsText])

  useEffect(() => {
    if (open && info?.text) {
      infoRef.current?.scrollIntoView({ block: "nearest" })
    }
  }, [open, info?.text])
  const currentModel =
    (state?.model?.ok && state.model.value ? state.model.value : undefined) ??
    instance.model ??
    completion?.currentModel ??
    ""
  const currentThinking =
    (state?.thinking?.ok && state.thinking.value ? state.thinking.value : undefined) ??
    thinkingLevel ??
    completion?.currentThinkingLevel ??
    ""
  const modelInList = models.some((option) => option.value === currentModel)
  const thinkingInList = levels.includes(currentThinking)

  return (
    <div className="header-popover-anchor" ref={anchorRef}>
      <button
        type="button"
        className="btn"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((current) => !current)}
      >
        Controls
      </button>

      {open ? (
        <div className="header-popover" role="dialog" aria-label="Instance controls">
          <div className="popover-head">
            <span>Controls</span>
            {latestNotice ? <span className="config-hint">{latestNotice}</span> : null}
          </div>

          <div className="config-body">
            {onThemeChange ? (
              <div className="config-field">
                <span>Theme</span>
                <div className="segmented" role="group" aria-label="Color scheme">
                  {(["light dark", "light", "dark"] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={theme === option}
                      onClick={() => onThemeChange(option)}
                    >
                      {option === "light dark" ? "System" : option === "light" ? "Light" : "Dark"}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <label className="config-field">
              <span>Model</span>
              <select
                value={currentModel}
                disabled={models.length === 0 || instance.state !== "live"}
                onChange={(event) => onRun("model", { value: event.currentTarget.value })}
              >
                {!currentModel ? (
                  <option value="" disabled>
                    choose a model
                  </option>
                ) : !modelInList ? (
                  <option value={currentModel}>{currentModel}</option>
                ) : null}
                {models.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="config-field">
              <span>Thinking</span>
              <select
                value={currentThinking}
                disabled={levels.length === 0 || instance.state !== "live"}
                onChange={(event) => onRun("thinking", { value: event.currentTarget.value })}
              >
                {!currentThinking ? (
                  <option value="" disabled>
                    choose a level
                  </option>
                ) : !thinkingInList ? (
                  <option value={currentThinking}>{currentThinking}</option>
                ) : null}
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
                <input
                  value={name}
                  disabled={instance.state !== "live"}
                  onChange={(event) => setName(event.target.value)}
                  aria-label="Instance name"
                />
                <button
                  type="submit"
                  className="btn"
                  disabled={instance.state !== "live" || !name.trim() || name.trim() === instance.name}
                >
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
                  disabled={instance.state !== "live"}
                  placeholder="optional focus"
                  onChange={(event) => setInstructions(event.target.value)}
                  aria-label="Compaction instructions"
                />
                <button type="submit" className="btn" disabled={instance.state !== "live"}>
                  Compact
                </button>
              </span>
            </form>

            <div className="config-field">
              <span>Settings</span>
              <span className="config-inline">
                <button type="button" className="btn" onClick={() => onRun("settings", {})}>
                  Show
                </button>
                <span className="config-hint">read-only</span>
              </span>
            </div>

            <div className="config-field">
              <span>Session</span>
              <span className="config-inline">
                <button type="button" className="btn" onClick={() => onInfo("session")}>
                  Info
                </button>
                <button type="button" className="btn" onClick={() => onInfo("export")}>
                  Export HTML
                </button>
              </span>
            </div>

            {settings?.settingsText ? (
              <pre ref={settingsRef} className="config-settings">
                {settings.settingsText}
              </pre>
            ) : null}
            {info?.error ? <p className="config-hint">refused: {info.error}</p> : null}
            {info?.text ? (
              <pre ref={infoRef} className="config-settings">
                {info.text}
              </pre>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
