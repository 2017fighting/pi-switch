import { describe, expect, test } from "bun:test"
import type { ConnectionConfigPatch, PiSwitchConfig } from "../src/config"
import {
  PISWITCH_COMMAND,
  firstRunGuidance,
  parsePiSwitchCommand,
  runPiSwitchCommand,
  type PiSwitchCommandTarget,
} from "../src/setup"

function createHarness(initial?: Partial<PiSwitchConfig>, env: Record<string, string | undefined> = {}) {
  let config: PiSwitchConfig = {
    machine: { id: "machine-1", name: "workstation" },
    server: "ws://127.0.0.1:7777",
    token: "",
    ...initial,
  }
  const notes: Array<{ message: string; level: string }> = []
  let reconnects = 0

  const target: PiSwitchCommandTarget = {
    configPath: "/tmp/agent/pi-switch.json",
    env,
    status: () => ({ connection: config.token ? { phase: "connected" } : { phase: "error", reason: "no token" }, remoteClients: 2 }),
    read: async () => config,
    write: async (patch: ConnectionConfigPatch) => {
      if (patch.server !== undefined && !patch.server.startsWith("ws://") && !patch.server.startsWith("wss://")) {
        throw new Error("server URL must start with ws:// or wss://")
      }
      config = {
        machine: {
          ...config.machine,
          ...(patch.machineName !== undefined ? { name: patch.machineName } : {}),
        },
        server: patch.server ?? config.server,
        token: patch.token ?? config.token,
      }
      return config
    },
    reconnect: async () => {
      reconnects += 1
    },
    notify: (message, level = "info") => notes.push({ message, level }),
  }

  return { target, notes, getConfig: () => config, getReconnects: () => reconnects }
}

describe("parsing /piswitch commands", () => {
  test("blank and status map to status; setup captures multi-word machine names", () => {
    expect(parsePiSwitchCommand("")).toEqual({ kind: "status" })
    expect(parsePiSwitchCommand("status")).toEqual({ kind: "status" })
    expect(parsePiSwitchCommand("setup wss://host.test tok-1 my laptop")).toEqual({
      kind: "setup",
      server: "wss://host.test",
      token: "tok-1",
      machineName: "my laptop",
    })
  })

  test("missing arguments produce usage instructions instead of throwing", () => {
    expect(parsePiSwitchCommand("setup ws://localhost:7777").kind).toBe("usage")
    expect(parsePiSwitchCommand("server").kind).toBe("usage")
    expect(parsePiSwitchCommand("token").kind).toBe("usage")
  })
})

describe("running /piswitch commands", () => {
  test("status reports state, machine, server, token source, and never leaks the secret", async () => {
    const harness = createHarness({ token: "super-secret-value" })
    await runPiSwitchCommand("", harness.target)

    expect(harness.notes).toHaveLength(1)
    const text = harness.notes[0]!.message
    expect(text).toContain("pi-switch: 2 web")
    expect(text).toContain("workstation (machine-1)")
    expect(text).toContain("pi-switch.json")
    expect(text).not.toContain("super-secret-value")
  })

  test("setup saves config and reconnects immediately without leaking the token", async () => {
    const harness = createHarness()
    await runPiSwitchCommand("setup wss://switch.example.test tok-abc studio-box", harness.target)

    expect(harness.getReconnects()).toBe(1)
    expect(harness.getConfig()).toEqual({
      machine: { id: "machine-1", name: "studio-box" },
      server: "wss://switch.example.test",
      token: "tok-abc",
    })
    expect(harness.notes[0]!.level).toBe("info")
    expect(harness.notes[0]!.message).not.toContain("tok-abc")
  })

  test("server and token updates validate and trigger reconnect", async () => {
    const harness = createHarness({}, { PISWITCH_TOKEN: "env-tok" })
    await runPiSwitchCommand("token file-tok", harness.target)
    expect(harness.getReconnects()).toBe(1)
    expect(harness.notes[0]!.message).toContain("PISWITCH_TOKEN env currently overrides")

    await runPiSwitchCommand("server https://bad", harness.target)
    expect(harness.getReconnects()).toBe(1)
    expect(harness.notes[1]!.level).toBe("error")
  })

  test("status names the PISWITCH_SERVER override, and saving a server says the env still wins", async () => {
    const harness = createHarness({}, { PISWITCH_SERVER: "wss://env.example.test" })
    await runPiSwitchCommand("status", harness.target)
    expect(harness.notes[0]!.message).toContain("wss://env.example.test (PISWITCH_SERVER env)")

    await runPiSwitchCommand("server wss://file.example.test", harness.target)
    expect(harness.getReconnects()).toBe(1)
    expect(harness.getConfig().server).toBe("wss://file.example.test")
    expect(harness.notes[1]!.message).toContain("PISWITCH_SERVER env currently overrides")
  })
})

describe("first-run onboarding guidance", () => {
  test("explains /piswitch setup when token is missing", () => {
    const msg = firstRunGuidance({
      created: true,
      hasToken: false,
      machineName: "laptop",
      configPath: "/home/dev/.pi/agent/pi-switch.json",
    })
    expect(msg).toContain(`/${PISWITCH_COMMAND} setup`)
    expect(msg).toContain("/home/dev/.pi/agent/pi-switch.json")
  })

  test("announces machine id initialization once when token is already present", () => {
    const first = firstRunGuidance({
      created: true,
      hasToken: true,
      machineName: "laptop",
      configPath: "/home/dev/.pi/agent/pi-switch.json",
    })
    expect(first).toContain("laptop")
    expect(
      firstRunGuidance({
        created: false,
        hasToken: true,
        machineName: "laptop",
        configPath: "/home/dev/.pi/agent/pi-switch.json",
      }),
    ).toBeUndefined()
  })
})
