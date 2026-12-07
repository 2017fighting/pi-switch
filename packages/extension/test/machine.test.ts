import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Machine } from "@piswitch/protocol"
import { configFile, readMachine, writeMachineName } from "../src/config"
import { MACHINE_COMMAND, createMachineFollower, runMachineCommand } from "../src/machine"

async function withConfigDir(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "piswitch-machine-"))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function fileOf(machine: Machine) {
  return JSON.stringify({ machine, server: "ws://127.0.0.1:7777", token: "shared" })
}

describe("writing the machine name", () => {
  test("the slash command rewrites machine.name and leaves the rest of the file alone", async () => {
    await withConfigDir(async (directory) => {
      await writeFile(configFile(directory), fileOf({ id: "machine-fixed", name: "laptop" }))

      const machine = await writeMachineName("studio", directory)
      expect(machine).toEqual({ id: "machine-fixed", name: "studio" })

      const written = JSON.parse(await readFile(configFile(directory), "utf8"))
      expect(written.machine).toEqual({ id: "machine-fixed", name: "studio" })
      expect(written.server).toBe("ws://127.0.0.1:7777")
      expect(written.token).toBe("shared")
    })
  })

  test("a machine name that is only whitespace is refused, and the file is untouched", async () => {
    await withConfigDir(async (directory) => {
      const original = fileOf({ id: "machine-fixed", name: "laptop" })
      await writeFile(configFile(directory), original)

      await expect(writeMachineName("   ", directory)).rejects.toThrow("cannot be blank")
      expect(await readFile(configFile(directory), "utf8")).toBe(original)
    })
  })

  test("the first rename on a machine creates the file the machine id lives in", async () => {
    await withConfigDir(async (directory) => {
      const machine = await writeMachineName("first-name", directory)
      expect(machine.id.length).toBeGreaterThan(0)

      const written = JSON.parse(await readFile(configFile(directory), "utf8"))
      expect(written.machine).toEqual({ id: machine.id, name: "first-name" })
    })
  })
})

describe("the terminal command", () => {
  test("it writes the name and says so in the terminal", async () => {
    const written: string[] = []
    const notes: string[] = []

    await runMachineCommand("  studio  ", {
      write: async (name) => {
        written.push(name)
        return { id: "machine-1", name }
      },
      notify: (message) => notes.push(message),
    })

    expect(written).toEqual(["studio"])
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain("studio")
  })

  test("with no argument it refuses rather than writing an empty name", async () => {
    const written: string[] = []
    const notes: string[] = []

    await runMachineCommand("   ", {
      write: async (name) => {
        written.push(name)
        return { id: "machine-1", name }
      },
      notify: (message) => notes.push(message),
    })

    expect(written).toEqual([])
    expect(notes[0]).toContain(`/${MACHINE_COMMAND} <name>`)
  })
})

describe("the heartbeat re-reads the shared file", () => {
  test("a name written by another pi is announced on the next beat, with no restart", async () => {
    await withConfigDir(async (directory) => {
      await writeFile(configFile(directory), fileOf({ id: "machine-fixed", name: "laptop" }))
      const announced: Machine[] = []
      const follower = createMachineFollower({
        initial: { id: "machine-fixed", name: "laptop" },
        read: () => readMachine(directory),
        announce: (machine) => announced.push(machine),
      })

      // Nothing changed, so the heartbeat is silent.
      await follower.refresh()
      expect(announced).toEqual([])

      // Another pi on this machine ran the same slash command.
      await writeMachineName("studio", directory)
      await follower.refresh()

      expect(announced).toEqual([{ id: "machine-fixed", name: "studio" }])
      expect(follower.machine.name).toBe("studio")

      // Announced once, not on every beat.
      await follower.refresh()
      expect(announced).toHaveLength(1)
    })
  })

  test("a file that has gone missing is silence, not a rename to nothing", async () => {
    await withConfigDir(async (directory) => {
      const announced: Machine[] = []
      const follower = createMachineFollower({
        initial: { id: "machine-fixed", name: "laptop" },
        read: () => readMachine(directory),
        announce: (machine) => announced.push(machine),
      })

      await follower.refresh()
      expect(announced).toEqual([])
      expect(follower.machine.name).toBe("laptop")
    })
  })

  test("a beat that overlaps a slow read does not stack another read behind it", async () => {
    let reads = 0
    let release: (machine: Machine | undefined) => void = () => {}
    const follower = createMachineFollower({
      initial: { id: "machine-fixed", name: "laptop" },
      read: () => {
        reads += 1
        return new Promise((resolve) => {
          release = resolve
        })
      },
      announce: () => {},
    })

    const first = follower.refresh()
    void follower.refresh()
    expect(reads).toBe(1)

    release({ id: "machine-fixed", name: "studio" })
    await first
    expect(follower.machine.name).toBe("studio")
  })
})
