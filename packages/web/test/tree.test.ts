import { describe, expect, test } from "bun:test"
import { applyFrame, emptyTree, findInstance, instanceCount, type TreeState } from "../src/tree"

const machine = { id: "machine-1", name: "workstation" }
const cwd = { path: "/home/dev/project", label: "~/project" }
const instance = {
  instanceId: "instance-1",
  name: "refactor-wire",
  model: null,
  cwd,
  state: "live" as const,
  hasPendingInteraction: false,
  seq: 2,
}

function snapshot(): TreeState {
  return applyFrame(emptyTree, {
    v: 1,
    type: "tree.snapshot",
    seq: 1,
    machines: [{ machine, cwds: [{ cwd, instances: [instance] }] }],
  })
}

describe("web tree reducer", () => {
  test("a snapshot paints machine, cwd and instance", () => {
    const state = snapshot()
    expect(state.machines).toHaveLength(1)
    expect(state.machines[0].cwds[0].instances[0].name).toBe("refactor-wire")
    expect(instanceCount(state)).toBe(1)
  })

  test("instance.joined adds a second instance under the right cwd", () => {
    const state = applyFrame(snapshot(), {
      v: 1,
      type: "instance.joined",
      seq: 3,
      machine,
      instance: { ...instance, instanceId: "instance-2", name: "auth-refactor", seq: 3 },
    })
    const names = state.machines[0].cwds[0].instances.map((entry) => entry.name)
    expect(names).toEqual(["auth-refactor", "refactor-wire"])
  })

  test("instance.stale updates the state in place without reordering", () => {
    const state = applyFrame(snapshot(), {
      v: 1,
      type: "instance.stale",
      seq: 4,
      instance: { ...instance, state: "stale", seq: 4 },
    })
    expect(state.machines[0].cwds[0].instances[0].state).toBe("stale")
    expect(instanceCount(state)).toBe(1)
  })

  test("a reattached instance comes back live in its place, not as a new row", () => {
    const stale = applyFrame(snapshot(), {
      v: 1,
      type: "instance.stale",
      seq: 4,
      instance: { ...instance, state: "stale", seq: 4 },
    })
    const live = applyFrame(stale, {
      v: 1,
      type: "instance.updated",
      seq: 6,
      instance: { ...instance, seq: 6 },
    })
    expect(live.machines[0].cwds[0].instances).toHaveLength(1)
    expect(live.machines[0].cwds[0].instances[0]).toMatchObject({ instanceId: "instance-1", state: "live" })
  })

  test("instance.updated renames the instance", () => {
    const state = applyFrame(snapshot(), {
      v: 1,
      type: "instance.updated",
      seq: 5,
      instance: { ...instance, name: "renamed-at-terminal", seq: 5 },
    })
    expect(state.machines[0].cwds[0].instances[0].name).toBe("renamed-at-terminal")
  })

  test("instance.left removes the instance and prunes empty groups", () => {
    const state = applyFrame(snapshot(), {
      v: 1,
      type: "instance.left",
      seq: 6,
      instanceId: "instance-1",
      reason: "socket_closed",
    })
    expect(state.machines).toEqual([])
  })

  test("the selected instance is read back live, so a rename follows it", () => {
    const state = applyFrame(snapshot(), {
      v: 1,
      type: "instance.updated",
      seq: 6,
      instance: { ...instance, name: "renamed-at-terminal" },
    })
    expect(findInstance(state, "instance-1")?.name).toBe("renamed-at-terminal")
    expect(findInstance(state, "instance-2")).toBeUndefined()
  })

  test("a machine rename repaints the heading without moving the instance", () => {
    const state = applyFrame(snapshot(), {
      v: 1,
      type: "instance.updated",
      seq: 6,
      instance: { ...instance, seq: 6 },
      machine: { id: "machine-1", name: "studio" },
    })
    expect(state.machines).toHaveLength(1)
    expect(state.machines[0].machine).toEqual({ id: "machine-1", name: "studio" })
    expect(state.machines[0].cwds[0].instances[0].instanceId).toBe("instance-1")
  })

  test("a machine rename names only the machine it is about", () => {
    const twoMachines = applyFrame(snapshot(), {
      v: 1,
      type: "instance.joined",
      seq: 3,
      machine: { id: "machine-2", name: "laptop" },
      instance: { ...instance, instanceId: "instance-2", cwd: { path: "/srv/app", label: "/srv/app" }, seq: 3 },
    })
    const state = applyFrame(twoMachines, {
      v: 1,
      type: "instance.updated",
      seq: 7,
      instance: { ...instance, seq: 7 },
      machine: { id: "machine-1", name: "studio" },
    })

    const names = Object.fromEntries(state.machines.map((entry) => [entry.machine.id, entry.machine.name]))
    expect(names).toEqual({ "machine-1": "studio", "machine-2": "laptop" })
  })

  test("an unknown frame leaves the tree untouched", () => {
    const before = snapshot()
    const after = applyFrame(before, { v: 1, type: "future.frame" } as never)
    expect(after).toBe(before)
  })
})
