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

/**
 * Read the machine identity or create it on first run. The extension owns the
 * file; the server never reads it.
 */
export async function loadOrCreateConfig(directory = configDirectory()): Promise<PiSwitchConfig> {
  const path = configFile(directory)

  try {
    const text = await readFile(path, "utf8")
    return normalizeConfig(JSON.parse(text))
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
  return config
}

/** File token unless `PISWITCH_TOKEN` overrides it, as the server runtime decided. */
export function resolveToken(config: PiSwitchConfig, env: Environment = process.env): string | undefined {
  const fromEnvironment = env.PISWITCH_TOKEN?.trim()
  if (fromEnvironment) return fromEnvironment
  const fromFile = config.token.trim()
  return fromFile.length > 0 ? fromFile : undefined
}
