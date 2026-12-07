import {
  PROTOCOL_VERSION,
  checkRead,
  cmdConfigSchema,
  type CmdConfig,
  type ConfigAction,
  type Envelope,
  type ResConfigEvent,
} from "@piswitch/protocol"

/**
 * The everyday configuration a browser can change on a running pi (#25).
 *
 * Everything here is a pi API that is reachable from an extension context:
 * `setModel`, `setThinkingLevel`, `setSessionName`, `getSettings` live on the
 * extension API, `compact` on the event context. None of them needs the command
 * context that the lifecycle commands use.
 *
 * `/settings` is **read-only in v1**: pi exposes `getSettings()` but no setter,
 * and changing settings would mean writing pi's settings file and reloading the
 * extension runtime — a different ticket. The readout is redacted before it
 * leaves the machine.
 */
export interface ConfigTarget {
  /** Resolve `provider/model` and apply it. False when pi refused the model. */
  setModel(reference: string): Promise<boolean>
  /** Apply a thinking level; false when the level is not one the model offers. */
  setThinkingLevel(level: string): boolean
  setSessionName(name: string): void
  compact(instructions?: string): void
  /** The current settings object; the bridge redacts it before sending. */
  settings(): unknown
}

export interface ConfigBridgeOptions {
  target: ConfigTarget
  send: (frame: ResConfigEvent) => void
}

const SECRET_KEY = /key|token|secret|password|credential/i

/**
 * Deep-copy `value`, replacing anything that looks like a credential with a
 * marker. Keys are kept so the readout stays legible: a person needs to see
 * *that* an API key is configured, never the key itself.
 */
export function redactSettings(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => redactSettings(entry))
  if (value === null || typeof value !== "object") return value

  const copy: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    copy[key] = SECRET_KEY.test(key) && typeof entry === "string" ? "[redacted]" : redactSettings(entry)
  }
  return copy
}

/** Frames this bridge does not own are ignored, so it can share the command channel. */
export class ConfigBridge {
  readonly #target: ConfigTarget
  readonly #send: (frame: ResConfigEvent) => void

  constructor(options: ConfigBridgeOptions) {
    this.#target = options.target
    this.#send = options.send
  }

  async handleFrame(frame: Envelope): Promise<void> {
    if (frame.type !== "cmd.config") return
    if (!checkRead(cmdConfigSchema, frame)) return
    await this.#run(frame as CmdConfig)
  }

  async #run(command: CmdConfig): Promise<void> {
    try {
      switch (command.action) {
        case "model": {
          const reference = required(command.value, "model")
          const applied = await this.#target.setModel(reference)
          this.#reply(command, applied ? {} : { error: "model_rejected" })
          return
        }
        case "thinking": {
          const level = required(command.value, "thinking")
          this.#reply(command, this.#target.setThinkingLevel(level) ? {} : { error: "thinking_level_rejected" })
          return
        }
        case "name": {
          const name = required(command.value, "name").trim()
          if (!name) {
            this.#reply(command, { error: "name_required" })
            return
          }
          this.#target.setSessionName(name)
          this.#reply(command, { value: name })
          return
        }
        case "compact":
          this.#target.compact(command.instructions?.trim() || undefined)
          this.#reply(command, {})
          return
        case "settings":
          this.#reply(command, {
            settingsText: `${JSON.stringify(redactSettings(this.#target.settings()), null, 2)}\n`,
          })
          return
      }
    } catch (error) {
      this.#reply(command, { error: error instanceof Error ? error.message : "config_failed" })
    }
  }

  #reply(command: CmdConfig, outcome: { error?: string; value?: string; settingsText?: string }): void {
    this.#send({
      v: PROTOCOL_VERSION,
      type: "res.config",
      requestId: command.requestId,
      action: command.action,
      ok: outcome.error === undefined,
      ...outcome,
    })
  }
}

function required(value: string | undefined, action: ConfigAction): string {
  const trimmed = value?.trim()
  if (!trimmed) throw new Error(`${action}_value_required`)
  return trimmed
}
