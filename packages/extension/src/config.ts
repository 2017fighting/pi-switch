import { randomUUID } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { homedir, hostname } from "node:os"
import { join } from "node:path"
import type { Machine } from "@piswitch/protocol"

export const CONFIG_FILENAME = "pi-switch.json"
export const DEFAULT_SERVER = "ws://127.0.0.1:7777"

export interface PiSwitchConfig {
  machine: Machine
  server: string
  token: string
}

export type Environment = Record<string, string | undefined>

/** `PI_CODING_AGENT_DIR` relocates pi's config directory; the default matches pi. */
export function configDirectory(env: Environment = process.env): string {
  const override = env.PI_CODING_AGENT_DIR?.trim()
  return override ? override : join(homedir(), ".pi", "agent")
}

export function configFile(directory = configDirectory()): string {
  return join(directory, CONFIG_FILENAME)
}

function normalizeConfig(value: unknown): PiSwitchConfig {
  if (typeof value !== "object" || value === null) {
    throw new Error("pi-switch config must be a JSON object")
  }

  const record = value as Record<string, unknown>
  const machine = record.machine
  if (
    typeof machine !== "object" ||
    machine === null ||
    typeof (machine as Record<string, unknown>).id !== "string" ||
    typeof (machine as Record<string, unknown>).name !== "string"
  ) {
    throw new Error("pi-switch config is missing machine.id or machine.name")
  }

  return {
    machine: {
      id: (machine as Record<string, string>).id,
      name: (machine as Record<string, string>).name,
    },
    server: typeof record.server === "string" && record.server.length > 0 ? record.server : DEFAULT_SERVER,
    token: typeof record.token === "string" ? record.token : "",
  }
}

export interface ConfigLoadResult {
  config: PiSwitchConfig
  created: boolean
}

export interface ConnectionConfigPatch {
  server?: string
  token?: string
  machineName?: string
}

/** Validate a WebSocket server URL (`ws://` or `wss://`). */
export function validateServerUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error("server URL cannot be blank")
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`invalid server URL: ${trimmed}`)
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error(`server URL must start with ws:// or wss:// (got ${parsed.protocol})`)
  }
  return trimmed
}

/**
 * Read the machine identity or create it on first run, reporting whether the
 * file was just created so first-run onboarding can explain itself once.
 */
export async function loadOrCreateConfigWithStatus(directory = configDirectory()): Promise<ConfigLoadResult> {
  const path = configFile(directory)

  try {
    const text = await readFile(path, "utf8")
    return { config: normalizeConfig(JSON.parse(text)), created: false }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }

  const config: PiSwitchConfig = {
    machine: { id: randomUUID(), name: hostname() || "machine" },
    server: DEFAULT_SERVER,
    token: "",
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  return { config, created: true }
}

/**
 * Read the machine identity or create it on first run. The extension owns the
 * file; the server never reads it.
 */
export async function loadOrCreateConfig(directory = configDirectory()): Promise<PiSwitchConfig> {
  const { config } = await loadOrCreateConfigWithStatus(directory)
  return config
}

/** File token unless `PISWITCH_TOKEN` overrides it, as the server runtime decided. */
export function resolveToken(config: PiSwitchConfig, env: Environment = process.env): string | undefined {
  const fromEnvironment = env.PISWITCH_TOKEN?.trim()
  if (fromEnvironment) return fromEnvironment
  const fromFile = config.token.trim()
  return fromFile.length > 0 ? fromFile : undefined
}

/** Which input supplied the server URL, for `/piswitch status` to name it. */
export type ServerSource = "env" | "config"

export interface ResolvedServer {
  server: string
  source: ServerSource
}

/**
 * The URL to dial: `PISWITCH_SERVER` when set, validated here so a typo fails
 * at connect time instead of dialing somewhere unintended, and the file's
 * `server` otherwise. Env wins for the same reason `PISWITCH_TOKEN` does: a
 * single shell can point at a different server without rewriting the file
 * every pi on this machine reads.
 */
export function resolveServer(config: PiSwitchConfig, env: Environment = process.env): ResolvedServer {
  const fromEnvironment = env.PISWITCH_SERVER?.trim()
  if (!fromEnvironment) return { server: config.server, source: "config" }
  try {
    return { server: validateServerUrl(fromEnvironment), source: "env" }
  } catch (error) {
    throw new Error(`PISWITCH_SERVER: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * The machine as the file now says it, for the heartbeat that keeps other pi
 * processes on this machine in step. Undefined when the file cannot be read or
 * no longer validates: a half-written or deleted file must not blank the name
 * every instance is already announced under.
 */
export async function readMachine(directory = configDirectory()): Promise<Machine | undefined> {
  try {
    return normalizeConfig(JSON.parse(await readFile(configFile(directory), "utf8"))).machine
  } catch {
    return undefined
  }
}

/**
 * Rewrite one or more connection/machine fields in `pi-switch.json`, keeping
 * `machine.id` and any unrelated fields intact.
 */
export async function writeConnectionConfig(
  patch: ConnectionConfigPatch,
  directory = configDirectory(),
): Promise<PiSwitchConfig> {
  const nextServer = patch.server !== undefined ? validateServerUrl(patch.server) : undefined
  const nextToken = patch.token !== undefined ? patch.token.trim() : undefined
  if (nextToken !== undefined && !nextToken) throw new Error("token cannot be blank")
  const nextMachineName = patch.machineName !== undefined ? patch.machineName.trim() : undefined
  if (nextMachineName !== undefined && !nextMachineName) throw new Error("a machine name cannot be blank")

  // Load first, so a first run creates the file this writes to.
  const current = await loadOrCreateConfig(directory)
  const path = configFile(directory)
  const raw = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>

  const machine =
    nextMachineName !== undefined
      ? { ...(raw.machine as Record<string, unknown>), name: nextMachineName }
      : (raw.machine as Record<string, unknown>)

  const updatedRaw = {
    ...raw,
    machine,
    ...(nextServer !== undefined ? { server: nextServer } : {}),
    ...(nextToken !== undefined ? { token: nextToken } : {}),
  }

  await writeFile(path, `${JSON.stringify(updatedRaw, null, 2)}\n`, { mode: 0o600 })
  return {
    machine: { ...current.machine, ...(nextMachineName !== undefined ? { name: nextMachineName } : {}) },
    server: nextServer ?? current.server,
    token: nextToken ?? current.token,
  }
}

/**
 * Rewrite `machine.name`, keeping everything else in the file as it was. This is
 * the one write the extension does after first run, and it is why the machine
 * name is shared: every pi on this machine reads the same file.
 *
 * Returns the machine the file now holds, so the caller can announce it now
 * instead of waiting for the next heartbeat.
 */
export async function writeMachineName(name: string, directory = configDirectory()): Promise<Machine> {
  const updated = await writeConnectionConfig({ machineName: name }, directory)
  return updated.machine
}