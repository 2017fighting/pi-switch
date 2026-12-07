import type {
  CommandFrame,
  Cwd,
  InstanceJoined,
  InstanceLeft,
  InstanceStale,
  InstanceUpdated,
  InstanceView,
  Machine,
  ResponseFrame,
  ServerFrame,
  SessionEvent,
  SessionFrame,
  TreeCwd,
  TreeMachine,
  TreeSnapshot,
} from "@piswitch/protocol"

export interface HubClient {
  send(frame: ServerFrame | CommandFrame): void
}

export interface InstanceRegistration {
  instanceId: string
  machine: Machine
  cwd: Cwd
  name: string
}

export type JoinResult = { ok: true } | { ok: false; code: "instance_already_live" }

export interface HubOptions {
  /** Three missed 10 s heartbeats by default. */
  staleAfterMs?: number
  /** Time spent stale before the instance is gone. */
  goneAfterMs?: number
}

/**
 * All live server state sits behind this interface: the tree, subscribers,
 * per-instance sequence numbers and the liveness timers. A later port or a
 * different store replaces this object, not the server.
 */
export interface Hub {
  join(registration: InstanceRegistration, client: HubClient): JoinResult
  leave(instanceId: string, reason: string): void
  /** A heartbeat arrived on the instance's socket. */
  touch(instanceId: string): void
  rename(instanceId: string, name: string): boolean
  list(): TreeSnapshot
  subscribe(client: HubClient): () => void
  /** Fan a delta out to every subscribed web client. */
  broadcast(frame: ServerFrame): void
  /**
   * Fan one projected session event out, stamping the instance it belongs to and
   * the next seq. False when the instance is no longer known.
   */
  publish(instanceId: string, event: SessionEvent): boolean
  /**
   * Relay a command to one instance's extension socket, remembering the web
   * client that asked so the response finds it again. False when the instance
   * is no longer known.
   */
  command(instanceId: string, frame: CommandFrame, reply: HubClient): boolean
  /** Deliver one extension response to the web client that made the request. */
  respond(frame: ResponseFrame): boolean
  instanceCount(): number
  dispose(): void
}

interface LiveInstance {
  instanceId: string
  machine: Machine
  cwd: Cwd
  name: string
  state: "live" | "stale"
  seq: number
  client: HubClient
  staleTimer?: ReturnType<typeof setTimeout>
  goneTimer?: ReturnType<typeof setTimeout>
}

const DEFAULT_STALE_AFTER_MS = 30_000
const DEFAULT_GONE_AFTER_MS = 300_000

export function createHub(options: HubOptions = {}): Hub {
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS
  const goneAfterMs = options.goneAfterMs ?? DEFAULT_GONE_AFTER_MS

  const instances = new Map<string, LiveInstance>()
  const subscribers = new Set<HubClient>()
  /** One in-flight command per request id, so a response is not broadcast. */
  const pending = new Map<string, { instanceId: string; reply: HubClient }>()
  let sequence = 0

  const nextSeq = () => {
    sequence += 1
    return sequence
  }

  const broadcast = (frame: ServerFrame) => {
    for (const client of subscribers) {
      try {
        client.send(frame)
      } catch {
        subscribers.delete(client)
      }
    }
  }

  const view = (instance: LiveInstance): InstanceView => ({
    instanceId: instance.instanceId,
    name: instance.name,
    model: null,
    cwd: instance.cwd,
    state: instance.state,
    hasPendingInteraction: false,
    seq: instance.seq,
  })

  const clearTimers = (instance: LiveInstance) => {
    if (instance.staleTimer) clearTimeout(instance.staleTimer)
    if (instance.goneTimer) clearTimeout(instance.goneTimer)
    instance.staleTimer = undefined
    instance.goneTimer = undefined
  }

  function markStale(instance: LiveInstance) {
    const current = instances.get(instance.instanceId)
    if (!current || current !== instance || current.state !== "live") return

    current.state = "stale"
    current.seq = nextSeq()
    const frame: InstanceStale = {
      v: 1,
      type: "instance.stale",
      seq: current.seq,
      instance: view(current),
    }
    broadcast(frame)

    current.goneTimer = setTimeout(() => {
      const stillThere = instances.get(current.instanceId)
      if (stillThere === current && current.state === "stale") {
        leave(current.instanceId, "grace_expired")
      }
    }, goneAfterMs)
  }

  function armStaleTimer(instance: LiveInstance) {
    if (instance.staleTimer) clearTimeout(instance.staleTimer)
    instance.staleTimer = setTimeout(() => markStale(instance), staleAfterMs)
  }

  function leave(instanceId: string, reason: string) {
    const instance = instances.get(instanceId)
    if (!instance) return

    clearTimers(instance)
    instances.delete(instanceId)
    for (const [requestId, request] of pending) {
      if (request.instanceId === instanceId) pending.delete(requestId)
    }

    const frame: InstanceLeft = {
      v: 1,
      type: "instance.left",
      seq: nextSeq(),
      instanceId,
      reason,
    }
    broadcast(frame)
  }

  function join(registration: InstanceRegistration, client: HubClient): JoinResult {
    const existing = instances.get(registration.instanceId)
    if (existing) {
      if (existing.state === "live" && existing.client !== client) {
        return { ok: false, code: "instance_already_live" }
      }

      clearTimers(existing)
      existing.client = client
      existing.machine = registration.machine
      existing.cwd = registration.cwd
      existing.name = registration.name
      existing.state = "live"
      existing.seq = nextSeq()
      armStaleTimer(existing)

      const frame: InstanceUpdated = {
        v: 1,
        type: "instance.updated",
        seq: existing.seq,
        instance: view(existing),
      }
      broadcast(frame)
      return { ok: true }
    }

    const instance: LiveInstance = {
      instanceId: registration.instanceId,
      machine: registration.machine,
      cwd: registration.cwd,
      name: registration.name,
      state: "live",
      seq: nextSeq(),
      client,
    }
    instances.set(instance.instanceId, instance)
    armStaleTimer(instance)

    const frame: InstanceJoined = {
      v: 1,
      type: "instance.joined",
      seq: instance.seq,
      machine: instance.machine,
      instance: view(instance),
    }
    broadcast(frame)
    return { ok: true }
  }

  function touch(instanceId: string) {
    const instance = instances.get(instanceId)
    if (!instance) return

    if (instance.state === "stale") {
      instance.state = "live"
      instance.seq = nextSeq()
      if (instance.goneTimer) clearTimeout(instance.goneTimer)
      instance.goneTimer = undefined
      const frame: InstanceUpdated = {
        v: 1,
        type: "instance.updated",
        seq: instance.seq,
        instance: view(instance),
      }
      broadcast(frame)
    }

    armStaleTimer(instance)
  }

  function rename(instanceId: string, name: string) {
    const instance = instances.get(instanceId)
    if (!instance) return false

    instance.name = name
    instance.seq = nextSeq()
    const frame: InstanceUpdated = {
      v: 1,
      type: "instance.updated",
      seq: instance.seq,
      instance: view(instance),
    }
    broadcast(frame)
    return true
  }

  function publish(instanceId: string, event: SessionEvent) {
    const instance = instances.get(instanceId)
    if (!instance) return false

    const frame: SessionFrame = { ...event, seq: nextSeq(), instanceId }
    broadcast(frame)
    return true
  }

  function command(instanceId: string, frame: CommandFrame, reply: HubClient) {
    const instance = instances.get(instanceId)
    if (!instance) return false

    pending.set(frame.requestId, { instanceId, reply })
    try {
      instance.client.send(frame)
    } catch {
      pending.delete(frame.requestId)
      return false
    }
    return true
  }

  function respond(frame: ResponseFrame) {
    const request = pending.get(frame.requestId)
    if (!request) return false

    pending.delete(frame.requestId)
    try {
      request.reply.send(frame)
    } catch {
      return false
    }
    return true
  }

  function list(): TreeSnapshot {
    const machines = new Map<
      string,
      { machine: Machine; cwds: Map<string, { cwd: Cwd; instances: InstanceView[] }> }
    >()

    for (const instance of instances.values()) {
      let machine = machines.get(instance.machine.id)
      if (!machine) {
        machine = { machine: instance.machine, cwds: new Map() }
        machines.set(instance.machine.id, machine)
      }

      let cwd = machine.cwds.get(instance.cwd.path)
      if (!cwd) {
        cwd = { cwd: instance.cwd, instances: [] }
        machine.cwds.set(instance.cwd.path, cwd)
      }
      cwd.instances.push(view(instance))
    }

    const treeMachines: TreeMachine[] = [...machines.values()]
      .sort(
        (left, right) =>
          left.machine.name.localeCompare(right.machine.name) ||
          left.machine.id.localeCompare(right.machine.id),
      )
      .map(({ machine, cwds }) => {
        const treeCwds: TreeCwd[] = [...cwds.values()]
          .sort((left, right) => left.cwd.path.localeCompare(right.cwd.path))
          .map(({ cwd, instances: instancesInCwd }) => ({
            cwd,
            instances: instancesInCwd.sort(
              (left, right) =>
                left.name.localeCompare(right.name) ||
                left.instanceId.localeCompare(right.instanceId),
            ),
          }))
        return { machine, cwds: treeCwds }
      })

    return {
      v: 1,
      type: "tree.snapshot",
      seq: nextSeq(),
      machines: treeMachines,
    }
  }

  function subscribe(client: HubClient) {
    subscribers.add(client)
    return () => {
      subscribers.delete(client)
    }
  }

  function dispose() {
    for (const instance of instances.values()) clearTimers(instance)
    instances.clear()
    subscribers.clear()
    pending.clear()
  }

  return {
    join,
    leave,
    touch,
    rename,
    list,
    subscribe,
    broadcast,
    publish,
    command,
    respond,
    instanceCount: () => instances.size,
    dispose,
  }
}
