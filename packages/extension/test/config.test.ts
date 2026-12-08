import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  DEFAULT_SERVER,
  configDirectory,
  configFile,
  loadOrCreateConfig,
  loadOrCreateConfigWithStatus,
  resolveServer,
  resolveToken,
  writeConnectionConfig,
} from "../src/config"

async function withConfigDir(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "piswitch-config-"))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

describe("pi-switch config", () => {
  test("relocates with PI_CODING_AGENT_DIR and names pi-switch.json", () => {
    expect(configDirectory({ PI_CODING_AGENT_DIR: "/tmp/agent" })).toBe("/tmp/agent")
    expect(configFile("/tmp/agent")).toBe("/tmp/agent/pi-switch.json")
  })

  test("creates the machine identity on first run and reports created only once", async () => {
    await withConfigDir(async (directory) => {
      const first = await loadOrCreateConfigWithStatus(directory)
      expect(first.created).toBe(true)
      expect(first.config.server).toBe(DEFAULT_SERVER)
      expect(first.config.token).toBe("")
      expect(first.config.machine.id.length).toBeGreaterThan(0)
      expect(first.config.machine.name.length).toBeGreaterThan(0)

      const written = JSON.parse(await readFile(configFile(directory), "utf8"))
      expect(written.machine.id).toBe(first.config.machine.id)

      const second = await loadOrCreateConfigWithStatus(directory)
      expect(second.created).toBe(false)
      expect(second.config).toEqual(first.config)
    })
  })

  test("writeConnectionConfig updates server, token, and machine name without losing machine id", async () => {
    await withConfigDir(async (directory) => {
      const initial = await loadOrCreateConfig(directory)
      const updated = await writeConnectionConfig(
        { server: "wss://switch.example.test/ws", token: "secret-123", machineName: "macbook" },
        directory,
      )
      expect(updated).toEqual({
        machine: { id: initial.machine.id, name: "macbook" },
        server: "wss://switch.example.test/ws",
        token: "secret-123",
      })
      expect(await loadOrCreateConfig(directory)).toEqual(updated)
    })
  })

  test("writeConnectionConfig rejects non-websocket URLs and blank tokens", async () => {
    await withConfigDir(async (directory) => {
      await expect(writeConnectionConfig({ server: "https://example.test" }, directory)).rejects.toThrow(
        "ws:// or wss://",
      )
      await expect(writeConnectionConfig({ token: "   " }, directory)).rejects.toThrow("token cannot be blank")
    })
  })

  test("reads the machine identity again on the next load", async () => {
    await withConfigDir(async (directory) => {
      await writeFile(
        configFile(directory),
        JSON.stringify({
          machine: { id: "machine-fixed", name: "desk" },
          server: "ws://example.test:9000",
          token: "file-token",
        }),
      )
      const config = await loadOrCreateConfig(directory)
      expect(config).toEqual({
        machine: { id: "machine-fixed", name: "desk" },
        server: "ws://example.test:9000",
        token: "file-token",
      })
    })
  })

  test("the environment token overrides the file token", async () => {
    const config = {
      machine: { id: "machine-fixed", name: "desk" },
      server: DEFAULT_SERVER,
      token: "file-token",
    }
    expect(resolveToken(config, {})).toBe("file-token")
    expect(resolveToken(config, { PISWITCH_TOKEN: "env-token" })).toBe("env-token")
    expect(resolveToken({ ...config, token: "" }, {})).toBeUndefined()
  })

  test("the environment server overrides the file server and is validated", () => {
    const config = {
      machine: { id: "machine-fixed", name: "desk" },
      server: "ws://file.test:7777",
      token: "file-token",
    }
    expect(resolveServer(config, {})).toEqual({ server: "ws://file.test:7777", source: "config" })
    expect(resolveServer(config, { PISWITCH_SERVER: "  " })).toEqual({
      server: "ws://file.test:7777",
      source: "config",
    })
    expect(resolveServer(config, { PISWITCH_SERVER: " wss://env.test " })).toEqual({
      server: "wss://env.test",
      source: "env",
    })
    expect(() => resolveServer(config, { PISWITCH_SERVER: "https://env.test" })).toThrow("PISWITCH_SERVER")
  })
})
