import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SERVER_VERSION, runCli, type CliIo } from "../src/cli"
import type { ServerOptions } from "../src/server"

function captureIo(env: Record<string, string | undefined> = {}) {
  const stdout: string[] = []
  const stderr: string[] = []
  const started: ServerOptions[] = []

  const io: CliIo = {
    env,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
    startServer: (options) => {
      started.push(options)
      return {
        port: options.port ?? 7777,
        httpUrl: `http://${options.hostname ?? "127.0.0.1"}:${options.port ?? 7777}`,
        origin: `http://${options.hostname ?? "127.0.0.1"}:${options.port ?? 7777}`,
        hub: {} as never,
        stop: async () => {},
      }
    },
  }

  return { io, stdout, stderr, started }
}

async function withTempDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "piswitch-cli-"))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe("server CLI & setup", () => {
  test("prints version and help", async () => {
    const ver = captureIo()
    expect(await runCli(["--version"], ver.io)).toBe(0)
    expect(ver.stdout.join("\n")).toBe(`piswitch ${SERVER_VERSION}`)

    const help = captureIo()
    expect(await runCli(["--help"], help.io)).toBe(0)
    expect(help.stdout.join("\n")).toContain("piswitch setup")
  })

  test("refuses to start without PISWITCH_TOKEN and points to setup", async () => {
    const { io, stderr, started } = captureIo({})
    expect(await runCli([], io)).toBe(1)
    expect(started).toHaveLength(0)
    expect(stderr.join("\n")).toContain("piswitch setup")
  })

  test("setup creates pi-switch.json with a generated token and preserves identity on rerun", async () => {
    await withTempDir(async (dir) => {
      const first = captureIo({ PI_CODING_AGENT_DIR: dir })
      expect(await runCli(["setup", "--machine", "desk-box"], first.io)).toBe(0)

      const configPath = join(dir, "pi-switch.json")
      const created = JSON.parse(await readFile(configPath, "utf8"))
      expect(created.machine.name).toBe("desk-box")
      expect(created.machine.id.length).toBeGreaterThan(0)
      expect(created.server).toBe("ws://127.0.0.1:7777")
      expect(created.token).toMatch(/^[0-9a-f]{64}$/)
      expect(first.stdout.join("\n")).toContain(`PISWITCH_TOKEN=${created.token}`)

      // Second run without --force keeps the existing machine id and token.
      const second = captureIo({ PI_CODING_AGENT_DIR: dir })
      expect(await runCli(["setup", "--server", "wss://switch.example.test/ws"], second.io)).toBe(0)
      const updated = JSON.parse(await readFile(configPath, "utf8"))
      expect(updated).toEqual({
        machine: created.machine,
        server: "wss://switch.example.test/ws",
        token: created.token,
      })
      expect(second.stdout.join("\n")).toContain("token:   preserved")

      // --force rotates the token while keeping machine id.
      const third = captureIo({ PI_CODING_AGENT_DIR: dir })
      expect(await runCli(["setup", "--force"], third.io)).toBe(0)
      const rotated = JSON.parse(await readFile(configPath, "utf8"))
      expect(rotated.machine).toEqual(created.machine)
      expect(rotated.token).not.toBe(created.token)
      expect(rotated.token).toMatch(/^[0-9a-f]{64}$/)
    })
  })

  test("setup rejects non-websocket server URLs without touching existing config", async () => {
    await withTempDir(async (dir) => {
      const configPath = join(dir, "pi-switch.json")
      await writeFile(configPath, '{"machine":{"id":"m1","name":"box"},"server":"ws://127.0.0.1:7777","token":"keep"}\n')

      const { io, stderr } = captureIo({ PI_CODING_AGENT_DIR: dir })
      expect(await runCli(["setup", "--server", "http://127.0.0.1:7777"], io)).toBe(1)
      expect(stderr.join("\n")).toContain("ws:// or wss://")
      expect(JSON.parse(await readFile(configPath, "utf8")).token).toBe("keep")
    })
  })

  test("starts the server when PISWITCH_TOKEN is set", async () => {
    const { io, stdout, started } = captureIo({ PISWITCH_TOKEN: "tok-1" })
    expect(await runCli(["--host", "0.0.0.0", "--port", "8888", "--log-level", "debug"], io)).toBe(0)
    expect(started).toEqual([
      {
        token: "tok-1",
        hostname: "0.0.0.0",
        port: 8888,
        allowOrigins: [],
        logLevel: "debug",
      },
    ])
    expect(stdout[0]).toContain("http://0.0.0.0:8888")
  })

  test("reads PISWITCH_HOST, PISWITCH_PORT, PISWITCH_ALLOW_ORIGIN, and PISWITCH_LOG_LEVEL while letting flags override", async () => {
    const { io, started } = captureIo({
      PISWITCH_TOKEN: "tok-env",
      PISWITCH_HOST: "0.0.0.0",
      PISWITCH_PORT: "9000",
      PISWITCH_ALLOW_ORIGIN: "https://a.example.com, https://b.example.com",
      PISWITCH_LOG_LEVEL: "trace",
    })
    expect(await runCli(["--port", "9001", "--allow-origin", "https://c.example.com"], io)).toBe(0)
    expect(started).toEqual([
      {
        token: "tok-env",
        hostname: "0.0.0.0",
        port: 9001,
        allowOrigins: ["https://a.example.com", "https://b.example.com", "https://c.example.com"],
        logLevel: "trace",
      },
    ])
  })

  test("rejects invalid PISWITCH_PORT or PISWITCH_LOG_LEVEL env values", async () => {
    const badPort = captureIo({ PISWITCH_TOKEN: "tok", PISWITCH_PORT: "not-a-port" })
    expect(await runCli([], badPort.io)).toBe(1)
    expect(badPort.stderr.join("\n")).toContain("PISWITCH_PORT")

    const badLevel = captureIo({ PISWITCH_TOKEN: "tok", PISWITCH_LOG_LEVEL: "verbose" })
    expect(await runCli([], badLevel.io)).toBe(1)
    expect(badLevel.stderr.join("\n")).toContain("PISWITCH_LOG_LEVEL")
  })
})
