import type { InstanceView, Machine, ServerFrame, TreeMachine, TreeSnapshot } from "@piswitch/protocol"

export interface TreeState {
  seq: number
  machines: TreeMachine[]
}

export const emptyTree: TreeState = { seq: 0, machines: [] }

function byName(left: InstanceView, right: InstanceView): number {
  return left.name.localeCompare(right.name) || left.instanceId.localeCompare(right.instanceId)
}

function sortMachines(machines: TreeMachine[]): TreeMachine[] {
  return [...machines]
    .sort(
      (left, right) =>
        left.machine.name.localeCompare(right.machine.name) ||
        left.machine.id.localeCompare(right.machine.id),
    )
    .map((entry) => ({
      ...entry,
      cwds: [...entry.cwds]
        .sort((left, right) => left.cwd.path.localeCompare(right.cwd.path))
        .map((group) => ({ ...group, instances: [...group.instances].sort(byName) })),
    }))
}

function placeInstance(state: TreeState, machine: Machine, instance: InstanceView): TreeState {
  const machines = state.machines.map((entry) => ({
    ...entry,
    cwds: entry.cwds.map((group) => ({ ...group, instances: [...group.instances] })),
  }))

  let machineEntry = machines.find((entry) => entry.machine.id === machine.id)
  if (!machineEntry) {
    machineEntry = { machine, cwds: [] }
    machines.push(machineEntry)
  }

  let cwdEntry = machineEntry.cwds.find((group) => group.cwd.path === instance.cwd.path)
  if (!cwdEntry) {
    cwdEntry = { cwd: instance.cwd, instances: [] }
    machineEntry.cwds.push(cwdEntry)
  }

  const existing = cwdEntry.instances.findIndex((entry) => entry.instanceId === instance.instanceId)
  if (existing >= 0) cwdEntry.instances[existing] = instance
  else cwdEntry.instances.push(instance)

  return { seq: Math.max(state.seq, instance.seq), machines: sortMachines(machines) }
}

/**
 * One instance repainted where it stands. `machine` travels only on a machine
 * rename: the heading is drawn from the machine, so it is replaced with it
 * rather than left stale above the instances that moved with it.
 */
function replaceInstance(state: TreeState, instance: InstanceView, machine?: Machine): TreeState {
  let found = false
  const machines = state.machines.map((machineEntry) => ({
    ...machineEntry,
    ...(machine && machineEntry.machine.id === machine.id ? { machine } : {}),
    cwds: machineEntry.cwds.map((group) => ({
      ...group,
      instances: group.instances.map((entry) => {
        if (entry.instanceId !== instance.instanceId) return entry
        found = true
        return instance
      }),
    })),
  }))

  if (!found) return state
  return { seq: Math.max(state.seq, instance.seq), machines: sortMachines(machines) }
}

function removeInstance(state: TreeState, instanceId: string): TreeState {
  let removed = false
  const machines = state.machines
    .map((machineEntry) => {
      const cwds = machineEntry.cwds
        .map((group) => {
          const instances = group.instances.filter((entry) => {
            if (entry.instanceId !== instanceId) return true
            removed = true
            return false
          })
          return { ...group, instances }
        })
        .filter((group) => group.instances.length > 0)
      return { ...machineEntry, cwds }
    })
    .filter((machineEntry) => machineEntry.cwds.length > 0)

  if (!removed) return state
  return { seq: state.seq, machines }
}

/** Apply one server frame to the tree. Unknown frame types leave it untouched. */
export function applyFrame(state: TreeState, frame: ServerFrame): TreeState {
  switch (frame.type) {
    case "tree.snapshot":
      return fromSnapshot(frame)
    case "instance.joined":
      return placeInstance(state, frame.machine, frame.instance)
    case "instance.updated":
      return replaceInstance(state, frame.instance, frame.machine)
    case "instance.stale":
      return replaceInstance(state, frame.instance)
    case "instance.left":
      return removeInstance(state, frame.instanceId)
    default:
      return state
  }
}

export function fromSnapshot(snapshot: TreeSnapshot): TreeState {
  return { seq: snapshot.seq, machines: sortMachines(snapshot.machines) }
}

export function instanceCount(state: TreeState): number {
  return state.machines.reduce(
    (total, machineEntry) =>
      total + machineEntry.cwds.reduce((count, group) => count + group.instances.length, 0),
    0,
  )
}

/** The live view of one instance, so the selected pane follows renames and liveness. */
export function findInstance(state: TreeState, instanceId: string): InstanceView | undefined {
  for (const machineEntry of state.machines) {
    for (const group of machineEntry.cwds) {
      const found = group.instances.find((entry) => entry.instanceId === instanceId)
      if (found) return found
    }
  }
  return undefined
}
