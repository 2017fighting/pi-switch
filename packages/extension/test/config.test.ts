import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DEFAULT_SERVER, configFile, configDirectory, loadOrCreateConfig, resolveToken } from "../src/config"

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

  test("creates the machine identity on first run", async () => {
    await withConfigDir(async (directory) => {
      const config = await loadOrCreateConfig(directory)
      expect(config.server).toBe(DEFAULT_SERVER)
      expect(config.token).toBe("")
      expect(config.machine.id.length).toBeGreaterThan(0)
      expect(config.machine.name.length).toBeGreaterThan(0)

      const written = JSON.parse(await readFile(configFile(directory), "utf8"))
      expect(written.machine.id).toBe(config.machine.id)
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
})
