import {
  HISTORY_PAGE_LIMIT,
  HISTORY_PAGE_MAX_BYTES,
  HISTORY_RING_MAX_BYTES,
  HISTORY_RING_MAX_RECORDS,
  PROTOCOL_VERSION,
  interactionIdOf,
  PLUGIN_LIST_PENDING_TYPE,
  type CommandFrame,
  type CompletionListEvent,
  type Cwd,
  type HistoryPageErrorReply,
  type HistoryPageReply,
  type HistoryPageRequest,
  type InstanceJoined,
  type InstanceLeft,
  type InstanceSnapshot,
  type InstanceStale,
  type InstanceUpdated,
  type InstanceView,
  type InteractionRequestRecord,
  type Machine,
  type PluginEvent,
  type PluginListPendingRelay,
  type PluginListPendingReply,
  type PluginRelay,
  type RelayedRequest,
  type ResponseFrame,
  type ServerFrame,
  type SessionEvent,
  type SessionFrame,
  type TranscriptRecord,
  type TreeCwd,
  type TreeMachine,
  type TreeSnapshot,
} from "@piswitch/protocol"

export interface HubClient {
  /** A command goes to an extension socket, a request is relayed, anything else is fanned out. */
  send(frame: ServerFrame | CommandFrame | RelayedRequest | PluginRelay): void
}

export interface InstanceRegistration {
  instanceId: string
  machine: Machine
  cwd: Cwd
  name: string
  model?: string | null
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
  /** A socket ended on purpose: the instance is removed now. */
  leave(instanceId: string, reason: string, client?: HubClient): void
  /**
   * A socket was cut rather than closed: the instance stays listed, loses its
   * socket, and goes stale on the timer it already had, then gone.
   */
  drop(instanceId: string, client: HubClient): void
  /**
   * A heartbeat arrived on the instance's socket.
   */
  touch(instanceId: string): void
  /**
   * The machine's own name changed in the file every pi on it reads. Every
   * instance the machine hosts is renamed and repainted; false when this
   * instance is no longer known.
   */
  renameMachine(instanceId: string, machine: Machine): boolean
  rename(instanceId: string, name: string, model?: string | null): boolean
  /**
   * The answer to the cursor request the hub wrote after a reattach. False when
   * the frame is not that answer, so the server can relay it onwards.
   */
  reconcile(instanceId: string, reply: HistoryPageReply | HistoryPageErrorReply): boolean
  /**
   * The answer to the open-set request the hub wrote after a reattach: anything
   * opened during the gap is added, anything closed during the gap is dropped,
   * and every subscriber gets the corrected set. False when the frame is not
   * that answer.
   */
  reconcilePending(instanceId: string, reply: PluginListPendingReply): boolean
  /**
   * A browser's subscription to one instance: it wants that instance's frames,
   * so it counts as a web client the machine is told about. A subscriber watches
   * one instance at a time, and the returned function stops watching.
   */
  watch(instanceId: string, client: HubClient): () => void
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
   * Fan one opaque plugin event out, stamping the instance it belongs to and the
   * next seq. The server never looks inside `payload`, so a new capability needs
   * no server code. False when the instance is no longer known.
   */
  publishPlugin(instanceId: string, event: PluginEvent): boolean
  /**
   * Relay a command to one instance's extension socket, remembering the web
   * client that asked so the response finds it again. False when the instance
   * is no longer known.
   */
  command(instanceId: string, frame: CommandFrame, reply: HubClient): boolean
  /** Deliver one extension response to the web client that made the request. */
  respond(frame: ResponseFrame): boolean
  /**
   * First paint for one instance: the ring of records the server already holds,
   * with the session's identity. Never blocks on the machine.
   */
  snapshot(instanceId: string): InstanceSnapshot | undefined
  /** Relay a history or plugin request to the instance's extension socket. */
  forward(instanceId: string, frame: RelayedRequest | PluginRelay): boolean
  instanceCount(): number
  dispose(): void
}

/**
 * The last records of one instance, kept for first paint: bounded by count and
 * by bytes, so a browser paints without a round-trip and a long session does not
 * grow the server. `evicted` records whether the ring still reaches the
 * beginning of the session.
 */
interface HistoryRing {
  sessionId: string | null
  leafId: string | null
  entryCount: number
  records: TranscriptRecord[]
  evicted: boolean
}

function newRing(): HistoryRing {
  return { sessionId: null, leafId: null, entryCount: 0, records: [], evicted: false }
}

function recordBytes(record: TranscriptRecord): number {
  return new TextEncoder().encode(JSON.stringify(record)).length
}

function ringBytes(records: TranscriptRecord[]): number {
  return records.reduce((total, record) => total + recordBytes(record), 0)
}

/** Keep the ring bounded by count and bytes; one record is always kept. */
function trimRing(history: HistoryRing) {
  while (
    history.records.length > HISTORY_RING_MAX_RECORDS ||
    // A single record is always kept: the projection caps the bodies that would
    // make one enormous, and an empty ring paints nothing at all.
    (history.records.length > 1 && ringBytes(history.records) > HISTORY_RING_MAX_BYTES)
  ) {
    history.records.shift()
    history.evicted = true
  }
}

/**
 * The newest entry id the ring can prove, with the session leaf as the fallback
 * for a record whose id never arrived. Undefined means there is nothing to catch
 * up from, so a reattach does not ask.
 */
function lastKnownEntryId(history: HistoryRing): string | undefined {
  for (let index = history.records.length - 1; index >= 0; index -= 1) {
    const entryId = history.records[index].entryId
    if (entryId) return entryId
  }
  return history.leafId ?? undefined
}

interface LiveInstance {
  instanceId: string
  machine: Machine
  cwd: Cwd
  name: string
  model: string | null
  state: "live" | "stale"
  seq: number
  /** Undefined while the socket is cut: nothing can be sent to the machine. */
  client: HubClient | undefined
  history: HistoryRing
  /** The interactions this instance holds open, by id: what the browser paints. */
  pending: Map<string, InteractionRequestRecord>
  /** The cursor request the reattaching socket still owes an answer to. */
  reconcileRequestId?: string
  /** The open-set request the reattaching socket still owes an answer to. */
  reconcilePendingRequestId?: string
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
  /**
   * Which browsers watch which instance, outside the instance itself: a browser
   * may subscribe before the machine arrives, and a watch must outlive a socket
   * the server replaced. One browser watches one instance at a time.
   */
  const watchersByInstance = new Map<string, Set<HubClient>>()
  const instanceByWatcher = new Map<HubClient, string>()
  /** One in-flight command per request id, so a response is not broadcast. */
  const pending = new Map<string, { instanceId: string; reply: HubClient }>()
  let sequence = 0
  let requestSequence = 0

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
    model: instance.model,
    cwd: instance.cwd,
    state: instance.state,
    hasPendingInteraction: instance.pending.size > 0,
    seq: instance.seq,
  })

  /**
   * Tell the machine how many browsers are watching it. The count is the whole
   * presence vocabulary: the terminal draws a status line from it and a plugin
   * asks `hasRemoteClient()`, so there is nothing else to send.
   */
  function announcePresence(instance: LiveInstance) {
    const client = instance.client
    if (!client) return
    try {
      client.send({
        v: PROTOCOL_VERSION,
        type: "presence.updated",
        remoteClients: watchersByInstance.get(instance.instanceId)?.size ?? 0,
      })
    } catch {
      // The socket is already gone; the drop path will notice.
    }
  }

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

  function leave(instanceId: string, reason: string, client?: HubClient) {
    const instance = instances.get(instanceId)
    // A close that arrives after a reattach belongs to the socket this instance
    // already replaced; it must not take the live one with it.
    if (!instance || (client && instance.client !== client)) return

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

  /**
   * The socket was cut, not closed: the instance stays in the tree with nothing
   * to send to, so the stale timer armed by its last heartbeat takes it to stale
   * and the grace timer after that to gone.
   */
  function drop(instanceId: string, client: HubClient) {
    const instance = instances.get(instanceId)
    if (!instance || instance.client !== client) return
    instance.client = undefined
  }

  function join(registration: InstanceRegistration, client: HubClient): JoinResult {
    const existing = instances.get(registration.instanceId)
    if (existing) {
      // A live claimant with a socket is a duplicate; a live claimant whose
      // socket was cut, or one already stale, is the genuine reattach.
      if (existing.state === "live" && existing.client && existing.client !== client) {
        return { ok: false, code: "instance_already_live" }
      }

      clearTimers(existing)
      existing.client = client
      existing.machine = registration.machine
      existing.cwd = registration.cwd
      existing.name = registration.name
      if (registration.model !== undefined) existing.model = registration.model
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
      requestReconcile(existing)
      requestPendingReconcile(existing)
      announcePresence(existing)
      return { ok: true }
    }

    const instance: LiveInstance = {
      instanceId: registration.instanceId,
      machine: registration.machine,
      cwd: registration.cwd,
      name: registration.name,
      model: registration.model ?? null,
      state: "live",
      seq: nextSeq(),
      client,
      history: newRing(),
      pending: new Map(),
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
    // A browser may have subscribed before this machine existed; it is already
    // watching, so the terminal's status line must say so at once.
    announcePresence(instance)
    return { ok: true }
  }

  /**
   * A reattached instance holds a ring that stopped at its last heartbeat. Ask
   * the machine for the records after the last entry the server holds, so the
   * ring is extended rather than cleared. The socket was bound at `hello`, so
   * the request rides the same relay as `history.page`.
   */
  function requestReconcile(instance: LiveInstance) {
    const cursor = lastKnownEntryId(instance.history)
    if (!cursor || !instance.client) return

    requestSequence += 1
    const requestId = `reattach-${requestSequence}`
    instance.reconcileRequestId = requestId
    const request: HistoryPageRequest = {
      v: PROTOCOL_VERSION,
      type: "history.page",
      requestId,
      instanceId: instance.instanceId,
      afterEntryId: cursor,
      limit: HISTORY_PAGE_LIMIT,
      maxBytes: HISTORY_PAGE_MAX_BYTES,
      branch: "active",
    }
    try {
      instance.client.send(request)
    } catch {
      instance.reconcileRequestId = undefined
    }
  }

  /**
   * The answer to a reattach cursor request: the gap is appended to the ring (an
   * entry the server already holds is not added twice) and every subscriber gets
   * the reconciled first paint. A cursor the session never had means the id is a
   * new binding, so the instance leaves and joins in its place.
   */
  function reconcile(instanceId: string, reply: HistoryPageReply | HistoryPageErrorReply): boolean {
    const found = instances.get(instanceId)
    // Only the socket the hub asked can answer: a browser's own request id is not
    // allowed to masquerade as the reattach cursor.
    if (!found || found.reconcileRequestId !== reply.requestId) return false

    found.reconcileRequestId = undefined
    if ("code" in reply) {
      if (reply.code === "unknown_cursor") rejoin(found, "unknown_cursor")
      return true
    }

    const known = new Set(found.history.records.map((record) => record.entryId))
    for (const record of reply.records) {
      if (record.entryId && known.has(record.entryId)) continue
      if (record.entryId) known.add(record.entryId)
      found.history.records.push(record)
    }
    trimRing(found.history)
    found.history.leafId = reply.leafId
    found.history.entryCount = reply.entryCount

    const reconciled = snapshot(found.instanceId)
    if (reconciled) broadcast(reconciled)
    return true
  }

  /**
   * A reattached instance's open set is only as fresh as its last frame before
   * the cut. Ask the machine what it still holds, so a question asked during the
   * gap can reach the browser and one answered at the terminal meanwhile stops
   * being drawn. The extension answers from the cache of requests it has seen.
   */
  function requestPendingReconcile(instance: LiveInstance) {
    const client = instance.client
    if (!client) return

    requestSequence += 1
    const requestId = `reattach-pending-${requestSequence}`
    instance.reconcilePendingRequestId = requestId
    const request: PluginListPendingRelay = {
      v: PROTOCOL_VERSION,
      type: PLUGIN_LIST_PENDING_TYPE,
      requestId,
    }
    try {
      client.send(request)
    } catch {
      instance.reconcilePendingRequestId = undefined
    }
  }

  /**
   * The answer to the open-set request: the diff in both directions. A request
   * the server did not hold was opened during the gap; one the machine no longer
   * holds was closed during the gap. The corrected set is broadcast only when it
   * actually changed, so a reattach with nothing in flight is silent.
   */
  function reconcilePending(instanceId: string, reply: PluginListPendingReply): boolean {
    const found = instances.get(instanceId)
    // Only the socket the hub asked can answer: a browser's own listPending may
    // not masquerade as the machine's reattach diff.
    if (!found || found.reconcilePendingRequestId !== reply.requestId) return false

    found.reconcilePendingRequestId = undefined
    if (!reply.ok) return true

    const corrected = new Map<string, InteractionRequestRecord>()
    for (const request of reply.requests) corrected.set(request.interactionId, request)

    let changed = corrected.size !== found.pending.size
    for (const interactionId of corrected.keys()) {
      if (!found.pending.has(interactionId)) changed = true
    }
    found.pending = corrected
    if (!changed) return true

    // The tree entry says whether anything is open, so it is repainted too.
    found.seq = nextSeq()
    broadcast({
      v: PROTOCOL_VERSION,
      type: "instance.updated",
      seq: found.seq,
      instance: view(found),
    })
    broadcast({
      v: PROTOCOL_VERSION,
      type: "plugin.interaction.pending",
      seq: nextSeq(),
      instanceId: found.instanceId,
      payload: { requests: [...corrected.values()] },
    })
    return true
  }

  /**
   * One browser starts watching one instance, and stops watching the one it
   * watched before: a web client paints a single transcript at a time, so its
   * subscription moves rather than accumulating.
   */
  function watch(instanceId: string, client: HubClient): () => void {
    const previous = instanceByWatcher.get(client)
    if (previous === instanceId) return () => {}
    if (previous !== undefined) unwatch(previous, client)

    instanceByWatcher.set(client, instanceId)
    const watchers = watchersByInstance.get(instanceId) ?? new Set<HubClient>()
    watchers.add(client)
    watchersByInstance.set(instanceId, watchers)

    const instance = instances.get(instanceId)
    if (instance) announcePresence(instance)

    let stopped = false
    return () => {
      if (stopped) return
      stopped = true
      if (instanceByWatcher.get(client) !== instanceId) return
      instanceByWatcher.delete(client)
      unwatch(instanceId, client)
    }
  }

  function unwatch(instanceId: string, client: HubClient) {
    const watchers = watchersByInstance.get(instanceId)
    if (!watchers || !watchers.delete(client)) return
    if (watchers.size === 0) watchersByInstance.delete(instanceId)

    const instance = instances.get(instanceId)
    if (instance) announcePresence(instance)
  }

  /** The old binding is gone with its ring; the same socket joins a fresh one. */
  function rejoin(instance: LiveInstance, reason: string) {
    const client = instance.client
    const registration: InstanceRegistration = {
      instanceId: instance.instanceId,
      machine: instance.machine,
      cwd: instance.cwd,
      name: instance.name,
      model: instance.model,
    }
    leave(instance.instanceId, reason)
    if (client) join(registration, client)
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

  function rename(instanceId: string, name: string, model?: string | null) {
    const instance = instances.get(instanceId)
    if (!instance) return false

    instance.name = name
    if (model !== undefined) instance.model = model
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

  /**
   * The machine's heading is drawn from every instance it hosts, so a machine
   * rename is one repaint per instance, each carrying the new machine: the web
   * reducer replaces the instance and the heading with it.
   */
  function renameMachine(instanceId: string, machine: Machine) {
    if (!instances.get(instanceId)) return false

    for (const instance of instances.values()) {
      if (instance.machine.id !== machine.id) continue
      instance.machine = machine
      instance.seq = nextSeq()
      const frame: InstanceUpdated = {
        v: 1,
        type: "instance.updated",
        seq: instance.seq,
        instance: view(instance),
        machine,
      }
      broadcast(frame)
    }

    return true
  }

  function publish(instanceId: string, event: SessionEvent) {
    const instance = instances.get(instanceId)
    if (!instance) return false

    observe(instance.history, event)
    const frame: SessionFrame = { ...event, seq: nextSeq(), instanceId }
    broadcast(frame)
    return true
  }

  function command(instanceId: string, frame: CommandFrame, reply: HubClient) {
    const client = reachable(instanceId)
    if (!client) return false

    pending.set(frame.requestId, { instanceId, reply })
    try {
      client.send(frame)
    } catch {
      pending.delete(frame.requestId)
      return false
    }
    return true
  }

  /** Where to send for this instance right now, or nothing when it is stale or gone. */
  function reachable(instanceId: string): HubClient | undefined {
    const instance = instances.get(instanceId)
    if (!instance || instance.state !== "live") return undefined
    return instance.client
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

  /**
   * Keep the ring and the session's identity current from what the extension
   * projects. Committed records are what a browser paints; the head is where the
   * session stands; the entry id names the record that preceded it. Deltas, tool
   * activity and run lifecycle are live-only and leave the ring alone.
   */
  function observe(history: HistoryRing, event: SessionEvent) {
    if (event.type === "session.message") {
      history.records.push(event.record)
      trimRing(history)
      return
    }

    if (event.type === "session.entry_id") {
      const newest = history.records.length - 1
      if (newest >= 0 && !history.records[newest].entryId) {
        history.records[newest] = { ...history.records[newest], entryId: event.entryId }
      }
      return
    }

    if (event.type === "session.head") {
      history.sessionId = event.sessionId
      history.leafId = event.leafId
      history.entryCount = event.entryCount
    }
  }

  /**
   * First paint for one instance, served from the ring: what a browser that
   * connects now can paint without asking the machine anything.
   */
  function snapshot(instanceId: string): InstanceSnapshot | undefined {
    const instance = instances.get(instanceId)
    if (!instance) return undefined

    const { history } = instance
    const oldestEntryId = history.records[0]?.entryId
    return {
      v: 1,
      type: "instance.snapshot",
      seq: nextSeq(),
      instanceId,
      sessionId: history.sessionId,
      leafId: history.leafId,
      entryCount: history.entryCount,
      complete: !history.evicted && (history.records.length > 0 || (history.entryCount === 0 && history.leafId === null)),
      ...(oldestEntryId ? { oldestEntryId } : {}),
      records: [...history.records],
    }
  }

  function publishPlugin(instanceId: string, event: PluginEvent) {
    const instance = instances.get(instanceId)
    if (!instance) return false

    observePending(instance, event)
    // The capability owns the payload; the frame's type is the only field the
    // server reads, so no schema here.
    broadcast({ ...event, seq: nextSeq(), instanceId } as unknown as ServerFrame)
    return true
  }

  /**
   * Track the instance's open interactions from the frames the machine sends:
   * this is the set a browser replaces its cards with after a reattach, and what
   * `hasPendingInteraction` reports. A result frame answers one attempt and
   * leaves the interaction open; only the plugin's close takes it away.
   */
  function observePending(instance: LiveInstance, event: PluginEvent) {
    const interactionId = interactionIdOf(event.payload)
    if (!interactionId) return

    if (event.type === "plugin.interaction.request") {
      if (instance.pending.has(interactionId)) return
      const wasEmpty = instance.pending.size === 0
      instance.pending.set(interactionId, event.payload as InteractionRequestRecord)
      // The tree only carries whether anything is open, so the flag flipping is
      // the one moment the entry has to be repainted.
      if (wasEmpty) announcePendingFlag(instance)
      return
    }

    if (event.type === "plugin.interaction.closed") {
      if (instance.pending.delete(interactionId) && instance.pending.size === 0) {
        announcePendingFlag(instance)
      }
    }
  }

  /** The tree's `hasPendingInteraction` changed: repaint the entry, once. */
  function announcePendingFlag(instance: LiveInstance) {
    instance.seq = nextSeq()
    const frame: InstanceUpdated = {
      v: PROTOCOL_VERSION,
      type: "instance.updated",
      seq: instance.seq,
      instance: view(instance),
    }
    broadcast(frame)
  }

  function publishCompletion(instanceId: string, event: CompletionListEvent) {
    const instance = instances.get(instanceId)
    if (!instance) return false

    const frame: ServerFrame = { ...event, seq: nextSeq(), instanceId }
    broadcast(frame)
    return true
  }

  function forward(instanceId: string, frame: RelayedRequest) {
    const client = reachable(instanceId)
    if (!client) return false

    try {
      client.send(frame)
      return true
    } catch {
      return false
    }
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
    watchersByInstance.clear()
    instanceByWatcher.clear()
  }

  return {
    join,
    leave,
    drop,
    touch,
    rename,
    renameMachine,
    reconcile,
    reconcilePending,
    watch,
    list,
    subscribe,
    broadcast,
    publish,
    publishPlugin,
    publishCompletion,
    command,
    respond,
    snapshot,
    forward,
    instanceCount: () => instances.size,
    dispose,
  }
}
