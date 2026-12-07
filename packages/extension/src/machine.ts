import type { Machine } from "@piswitch/protocol"
import { configFile } from "./config"

/**
 * The one terminal command that changes the machine, not the session.
 *
 * A machine's name is shared state: every pi process on the machine reads it out
 * of `pi-switch.json`. So the command writes the file and nothing else — the
 * heartbeat is what carries the change, to this process and to the others on the
 * machine, within one beat.
 */
export const MACHINE_COMMAND = "piswitch-machine"

export interface MachineRenameTarget {
  /** Rewrite `machine.name` and hand back what the file now says. */
  write(name: string): Promise<Machine>
  /** Say what happened in the terminal; a written name is otherwise invisible there. */
  notify(message: string): void
}

/**
 * `pi /piswitch-machine <name>` renames the machine. A bare
 * `/piswitch-machine` is refused rather than guessed at.
 */
export async function runMachineCommand(args: string, target: MachineRenameTarget): Promise<void> {
  const name = args.trim()
  if (name.length === 0) {
    target.notify(`usage: /${MACHINE_COMMAND} <name>; the file is ${configFile()}`)
    return
  }

  const machine = await target.write(name)
  target.notify(`machine is now ${machine.name} (${configFile()})`)
}

export interface MachineFollowerOptions {
  /** What this process last believed, from the load that created its hello. */
  initial: Machine
  /** Read the shared file; undefined when it is unreadable or did not validate. */
  read(): Promise<Machine | undefined>
  /** Announce a name the file now holds to the server this process is attached to. */
  announce(machine: Machine): void
}

export interface MachineFollower {
  readonly machine: Machine
  /** One heartbeat's read: announce only when the file disagrees with what was announced. */
  refresh(): Promise<void>
}

/**
 * Keeps this pi in step with the machine file other pi processes on the machine
 * write. Driven from the heartbeat, so a rename written by one terminal reaches
 * every other terminal — and its server — inside one beat, with no restart.
 *
 * A missing or invalid file is silence, not a rename to nothing: the name the
 * instances are already announced under must not be blanked by a bad read.
 */
export function createMachineFollower(options: MachineFollowerOptions): MachineFollower {
  let machine = options.initial
  let reading = false

  return {
    get machine() {
      return machine
    },

    async refresh() {
      // One read at a time: a slow disk must not queue a heartbeat's worth of them.
      if (reading) return
      reading = true
      try {
        const current = await options.read()
        if (!current || current.name === machine.name) return
        machine = current
        options.announce(current)
      } finally {
        reading = false
      }
    },
  }
}
