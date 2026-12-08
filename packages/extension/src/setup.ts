import {
  configFile,
  loadOrCreateConfig,
  resolveToken,
  writeConnectionConfig,
  type ConnectionConfigPatch,
  type Environment,
  type PiSwitchConfig,
} from "./config"
import { piSwitchStatusText, type PiSwitchConnectionStatus } from "./presence"

export const PISWITCH_COMMAND = "piswitch"

export type PiSwitchSubcommand =
  | { kind: "status" }
  | { kind: "help" }
  | { kind: "server"; server: string }
  | { kind: "token"; token: string }
  | { kind: "machine"; name: string }
  | { kind: "setup"; server: string; token: string; machineName?: string }
  | { kind: "usage"; reason: string }

export interface PiSwitchCommandTarget {
  configPath?: string
  env?: Environment
  status(): { connection: PiSwitchConnectionStatus; remoteClients: number }
  read(): Promise<PiSwitchConfig>
  write(patch: ConnectionConfigPatch): Promise<PiSwitchConfig>
  reconnect(): Promise<void>
  notify(message: string, level?: "info" | "warning" | "error"): void
}

const HELP_TEXT = [
  `PiSwitch commands:`,
  `  /${PISWITCH_COMMAND} status                        show connection, machine, and config path`,
  `  /${PISWITCH_COMMAND} setup <ws-url> <token> [name] save server + token (and optional machine name) and connect`,
  `  /${PISWITCH_COMMAND} server <ws-url>               update server URL and reconnect`,
  `  /${PISWITCH_COMMAND} token <token>                 save token in config and reconnect`,
  `  /${PISWITCH_COMMAND} machine <name>                rename this machine`,
].join("\n")

/** Parse `/piswitch <subcommand> ...` arguments cleanly without guessing at partial inputs. */
export function parsePiSwitchCommand(args: string): PiSwitchSubcommand {
  const trimmed = args.trim()
  if (!trimmed || trimmed === "status") return { kind: "status" }
  if (trimmed === "help" || trimmed === "--help" || trimmed === "-h") return { kind: "help" }

  const parts = trimmed.split(/\s+/)
  const verb = parts[0]
  const rest = trimmed.slice(verb.length).trim()

  switch (verb) {
    case "server":
      return parts[1] && parts.length === 2
        ? { kind: "server", server: parts[1] }
        : { kind: "usage", reason: `usage: /${PISWITCH_COMMAND} server <ws://...|wss://...>` }
    case "token":
      return parts[1] && parts.length === 2
        ? { kind: "token", token: parts[1] }
        : { kind: "usage", reason: `usage: /${PISWITCH_COMMAND} token <token>` }
    case "machine":
      return rest.length > 0
        ? { kind: "machine", name: rest }
        : { kind: "usage", reason: `usage: /${PISWITCH_COMMAND} machine <name>` }
    case "setup": {
      if (parts.length < 3) {
        return { kind: "usage", reason: `usage: /${PISWITCH_COMMAND} setup <ws-url> <token> [machine-name]` }
      }
      const [, server, token, ...nameParts] = parts
      const machineName = nameParts.join(" ").trim()
      return {
        kind: "setup",
        server: server!,
        token: token!,
        ...(machineName ? { machineName } : {}),
      }
    }
    default:
      return { kind: "usage", reason: `unknown subcommand "${verb}"\n${HELP_TEXT}` }
  }
}

export function formatPiSwitchStatus(options: {
  config: PiSwitchConfig
  configPath: string
  env?: Environment
  connection: PiSwitchConnectionStatus
  remoteClients: number
}): string {
  const env = options.env ?? process.env
  const envToken = env.PISWITCH_TOKEN?.trim()
  const tokenSource = envToken
    ? "PISWITCH_TOKEN env"
    : options.config.token.trim()
      ? "pi-switch.json"
      : "missing"
  const envServer = env.PISWITCH_SERVER?.trim()
  const serverLine = envServer ? `${envServer} (PISWITCH_SERVER env)` : options.config.server
  const state =
    piSwitchStatusText(options.connection, options.remoteClients) ??
    (resolveToken(options.config, env) ? "pi-switch: closed" : "pi-switch: no token")

  return [
    `${state}`,
    `machine: ${options.config.machine.name} (${options.config.machine.id})`,
    `server:  ${serverLine}`,
    `token:   ${tokenSource}`,
    `config:  ${options.configPath}`,
  ].join("\n")
}

export function firstRunGuidance(options: {
  created: boolean
  hasToken: boolean
  machineName: string
  configPath: string
}): string | undefined {
  if (!options.hasToken) {
    const verb = options.created ? "created" : "loaded"
    return `PiSwitch ${verb} ${options.configPath} (machine: ${options.machineName}). Run /${PISWITCH_COMMAND} setup <ws-url> <token> or set PISWITCH_TOKEN.`
  }
  if (options.created) {
    return `PiSwitch initialized machine "${options.machineName}" in ${options.configPath} (rename with /${PISWITCH_COMMAND} machine <name>).`
  }
  return undefined
}

/** Execute `/piswitch ...` against the shared config file and live session connection. */
export async function runPiSwitchCommand(args: string, target: PiSwitchCommandTarget): Promise<void> {
  const parsed = parsePiSwitchCommand(args)
  const configPath = target.configPath ?? configFile()

  if (parsed.kind === "help") {
    target.notify(HELP_TEXT, "info")
    return
  }

  if (parsed.kind === "usage") {
    target.notify(parsed.reason, "warning")
    return
  }

  if (parsed.kind === "status") {
    const config = await target.read()
    const { connection, remoteClients } = target.status()
    target.notify(
      formatPiSwitchStatus({
        config,
        configPath,
        ...(target.env ? { env: target.env } : {}),
        connection,
        remoteClients,
      }),
      "info",
    )
    return
  }

  try {
    if (parsed.kind === "machine") {
      const updated = await target.write({ machineName: parsed.name })
      target.notify(`machine is now ${updated.machine.name} (${configPath})`, "info")
      return
    }

    if (parsed.kind === "server") {
      const updated = await target.write({ server: parsed.server })
      await target.reconnect()
      const envServer = (target.env ?? process.env).PISWITCH_SERVER?.trim()
      const suffix = envServer ? " (note: PISWITCH_SERVER env currently overrides file server)" : ""
      target.notify(`server is now ${updated.server}; reconnecting (${configPath})${suffix}`, "info")
      return
    }

    if (parsed.kind === "token") {
      await target.write({ token: parsed.token })
      await target.reconnect()
      const env = target.env ?? process.env
      const suffix = env.PISWITCH_TOKEN?.trim()
        ? " (note: PISWITCH_TOKEN env currently overrides file token)"
        : ""
      target.notify(`saved token to ${configPath}; reconnecting${suffix}`, "info")
      return
    }

    const updated = await target.write({
      server: parsed.server,
      token: parsed.token,
      ...(parsed.machineName !== undefined ? { machineName: parsed.machineName } : {}),
    })
    await target.reconnect()
    const envServer = (target.env ?? process.env).PISWITCH_SERVER?.trim()
    const suffix = envServer ? " (note: PISWITCH_SERVER env currently overrides file server)" : ""
    target.notify(
      `configured ${updated.machine.name} -> ${updated.server} (${configPath}); connecting${suffix}`,
      "info",
    )
  } catch (error) {
    target.notify(error instanceof Error ? error.message : String(error), "error")
  }
}

export { loadOrCreateConfig, writeConnectionConfig }
