import { randomBytes, randomUUID } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { homedir, hostname } from "node:os"
import { join } from "node:path"
import { startServer, type RunningServer, type ServerOptions } from "./server"

export const SERVER_VERSION = "0.1.0"
export const DEFAULT_SETUP_SERVER = "ws://127.0.0.1:7777"

export interface StartCliOptions {
  hostname: string
  port: number
  allowOrigins: string[]
  staleAfterMs?: number
  goneAfterMs?: number
  webDistDir?: string
  logLevel: "silent" | "info" | "debug" | "trace"
}

export interface SetupCliOptions {
  server?: string
  token?: string
  machineName?: string
  agentDir?: string
  force: boolean
}

export interface CliIo {
  env: Record<string, string | undefined>
  stdout(line: string): void
  stderr(line: string): void
  startServer(options: ServerOptions): RunningServer
  onSignal?(signal: "SIGINT" | "SIGTERM", handler: () => void): void
  exit?(code: number): void
}

function parseNumber(flag: string, value: string | undefined): number {
  if (value === undefined) throw new Error(`${flag} needs a value`)
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`${flag} must be a non-negative integer`)
  return parsed
}

function requireValue(flag: string, value: string | undefined): string {
  const trimmed = value?.trim()
  if (!trimmed) throw new Error(`${flag} needs a value`)
  return trimmed
}

function validateWebSocketUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`invalid --server URL: ${raw}`)
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error(`--server must start with ws:// or wss:// (got ${url.protocol})`)
  }
  return raw
}

function parseLogLevel(source: string, value: string | undefined): StartCliOptions["logLevel"] {
  if (value !== "silent" && value !== "info" && value !== "debug" && value !== "trace") {
    throw new Error(`${source} must be silent, info, debug or trace`)
  }
  return value
}

export function serverHelpText(): string {
  return [
    "Usage:",
    "  piswitch [options]               start the PiSwitch server",
    "  piswitch setup [options]         initialize ~/.pi/agent/pi-switch.json and print quickstart",
    "",
    "Server options:",
    "  --host <host>                    bind address (default PISWITCH_HOST or 127.0.0.1)",
    "  --port <port>                    port (default PISWITCH_PORT or 7777)",
    "  --allow-origin <origin>          extra browser origin allowed to connect (also PISWITCH_ALLOW_ORIGIN, comma-separated)",
    "  --stale-after-ms <ms>            missed-heartbeat window before stale (default 30000)",
    "  --gone-after-ms <ms>             stale window before gone (default 300000)",
    "  --web-dist <dir>                 built web app directory",
    "  --log-level <level>              silent, info, debug or trace (default PISWITCH_LOG_LEVEL or info)",
    "  -v, --version                    print version",
    "  -h, --help                       show this help",
    "",
    "PISWITCH_TOKEN must be set when starting the server; run `piswitch setup` for first-run config.",
  ].join("\n")
}

export function setupHelpText(): string {
  return [
    "Usage: piswitch setup [options]",
    "",
    "Creates or updates pi-switch.json for this machine and prints the server command.",
    "",
    "  --server <ws://...|wss://...>    server WebSocket URL (default ws://127.0.0.1:7777)",
    "  --token <token>                  shared extension token (default: random 32-byte hex)",
    "  --machine <name>                 display name for this machine (default: hostname)",
    "  --agent-dir <dir>                override pi agent directory (default: PI_CODING_AGENT_DIR or ~/.pi/agent)",
    "  --force                          replace an existing non-empty token in pi-switch.json",
    "  -h, --help                       show this help",
  ].join("\n")
}

export function parseStartArgs(
  argv: string[],
  env: Record<string, string | undefined> = {},
): { help?: true; version?: true; options?: StartCliOptions } {
  const envHost = env.PISWITCH_HOST?.trim()
  const envPort = env.PISWITCH_PORT?.trim()
  const envOrigins = (env.PISWITCH_ALLOW_ORIGIN ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
  const envLogLevel = env.PISWITCH_LOG_LEVEL?.trim()

  const options: StartCliOptions = {
    hostname: envHost || "127.0.0.1",
    port: envPort ? parseNumber("PISWITCH_PORT", envPort) : 7777,
    allowOrigins: envOrigins,
    logLevel: envLogLevel ? parseLogLevel("PISWITCH_LOG_LEVEL", envLogLevel) : "info",
  }

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    switch (flag) {
      case "--host":
        options.hostname = requireValue("--host", argv[++index])
        break
      case "--port":
        options.port = parseNumber("--port", argv[++index])
        break
      case "--allow-origin": {
        const origin = requireValue("--allow-origin", argv[++index])
        if (!options.allowOrigins.includes(origin)) options.allowOrigins.push(origin)
        break
      }
      case "--stale-after-ms":
        options.staleAfterMs = parseNumber("--stale-after-ms", argv[++index])
        break
      case "--gone-after-ms":
        options.goneAfterMs = parseNumber("--gone-after-ms", argv[++index])
        break
      case "--web-dist":
        options.webDistDir = requireValue("--web-dist", argv[++index])
        break
      case "--log-level":
        options.logLevel = parseLogLevel("--log-level", argv[++index])
        break
      case "--help":
      case "-h":
        return { help: true }
      case "--version":
      case "-v":
        return { version: true }
      default:
        throw new Error(`unknown flag: ${flag}`)
    }
  }

  return { options }
}

export function parseSetupArgs(argv: string[]): { help?: true; options?: SetupCliOptions } {
  const options: SetupCliOptions = { force: false }

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    switch (flag) {
      case "--server":
        options.server = validateWebSocketUrl(requireValue("--server", argv[++index]))
        break
      case "--token":
        options.token = requireValue("--token", argv[++index])
        break
      case "--machine":
        options.machineName = requireValue("--machine", argv[++index])
        break
      case "--agent-dir":
        options.agentDir = requireValue("--agent-dir", argv[++index])
        break
      case "--force":
        options.force = true
        break
      case "--help":
      case "-h":
        return { help: true }
      default:
        throw new Error(`unknown flag for setup: ${flag}`)
    }
  }

  return { options }
}

function resolveAgentDir(explicit: string | undefined, env: Record<string, string | undefined>): string {
  if (explicit) return explicit
  const fromEnv = env.PI_CODING_AGENT_DIR?.trim()
  return fromEnv ? fromEnv : join(homedir(), ".pi", "agent")
}

interface StoredConfig {
  machine?: { id?: unknown; name?: unknown }
  server?: unknown
  token?: unknown
  [key: string]: unknown
}

export async function runSetup(
  options: SetupCliOptions,
  env: Record<string, string | undefined>,
): Promise<{
  configPath: string
  machine: { id: string; name: string }
  server: string
  token: string
  tokenStatus: "generated" | "updated" | "preserved"
}> {
  const directory = resolveAgentDir(options.agentDir, env)
  const configPath = join(directory, "pi-switch.json")

  let existing: StoredConfig = {}
  try {
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`${configPath} must contain a JSON object`)
    }
    existing = parsed as StoredConfig
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }

  const existingId = typeof existing.machine?.id === "string" && existing.machine.id.trim() ? existing.machine.id : undefined
  const existingName =
    typeof existing.machine?.name === "string" && existing.machine.name.trim() ? existing.machine.name : undefined
  const existingServer = typeof existing.server === "string" && existing.server.trim() ? existing.server : undefined
  const existingToken = typeof existing.token === "string" && existing.token.trim() ? existing.token.trim() : undefined

  const machine = {
    id: existingId ?? randomUUID(),
    name: options.machineName ?? existingName ?? (hostname() || "machine"),
  }
  const server = options.server ?? existingServer ?? DEFAULT_SETUP_SERVER

  let token: string
  let tokenStatus: "generated" | "updated" | "preserved"
  if (options.token !== undefined) {
    token = options.token
    tokenStatus = "updated"
  } else if (existingToken && !options.force) {
    token = existingToken
    tokenStatus = "preserved"
  } else {
    token = randomBytes(32).toString("hex")
    tokenStatus = "generated"
  }

  await mkdir(directory, { recursive: true, mode: 0o700 })
  await writeFile(configPath, `${JSON.stringify({ ...existing, machine, server, token }, null, 2)}\n`, { mode: 0o600 })

  return { configPath, machine, server, token, tokenStatus }
}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const command = argv[0]

  if (command === "setup" || command === "init") {
    let parsed
    try {
      parsed = parseSetupArgs(argv.slice(1))
    } catch (error) {
      io.stderr(error instanceof Error ? error.message : String(error))
      return 1
    }
    if (parsed.help) {
      io.stdout(setupHelpText())
      return 0
    }
    const result = await runSetup(parsed.options!, io.env)
    io.stdout(`Configured PiSwitch in ${result.configPath}`)
    io.stdout(`  machine: ${result.machine.name} (${result.machine.id})`)
    io.stdout(`  server:  ${result.server}`)
    io.stdout(`  token:   ${result.tokenStatus}`)
    io.stdout("")
    io.stdout("Start the server:")
    io.stdout(`  PISWITCH_TOKEN=${result.token} piswitch --host 127.0.0.1 --port 7777`)
    io.stdout("Or in a checkout:")
    io.stdout(`  PISWITCH_TOKEN=${result.token} bun run start`)
    io.stdout("")
    io.stdout("Inside pi, check `/piswitch` or run `/piswitch setup <ws-url> <token>` from another machine.")
    return 0
  }

  let parsed
  try {
    parsed = parseStartArgs(argv, io.env)
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error))
    return 1
  }

  if (parsed.help) {
    io.stdout(serverHelpText())
    return 0
  }
  if (parsed.version) {
    io.stdout(`piswitch ${SERVER_VERSION}`)
    return 0
  }

  const token = io.env.PISWITCH_TOKEN?.trim()
  if (!token) {
    io.stderr("PISWITCH_TOKEN must be set to the shared token the extension presents.")
    io.stderr("Run `piswitch setup` (or `bun run setup`) to initialize pi-switch.json and generate a token, or run:")
    io.stderr('  PISWITCH_TOKEN="$(openssl rand -hex 32)" piswitch')
    return 1
  }

  const running = io.startServer({ ...parsed.options!, token })
  io.stdout(`PiSwitch server listening on ${running.httpUrl} (extension: ${running.httpUrl.replace("http", "ws")}/ext)`)

  if (io.onSignal) {
    const shutdown = async () => {
      await running.stop()
      io.exit?.(0)
    }
    io.onSignal("SIGINT", () => void shutdown())
    io.onSignal("SIGTERM", () => void shutdown())
  }
  return 0
}

export { startServer }
