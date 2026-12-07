import {
  PROTOCOL_VERSION,
  checkRead,
  pluginInteractionAnswerSchema,
  type Envelope,
  type ExtensionFrame,
  type InteractionRequestRecord,
  type PluginInteractionAnswerEvent,
} from "@piswitch/protocol"
import {
  AVAILABILITY_CHANNEL,
  INTERACTION_CHANNEL,
  PRESENCE_CHANNEL,
  PROBE_CHANNEL,
  isInteractionMessage,
  type Bus,
  type InteractionBusMessage,
} from "@piswitch/sdk"

export interface InteractionBridgeOptions {
  /** pi's shared bus; the SDK binds the same one. */
  events: Bus
  send(frame: ExtensionFrame): void
}

/**
 * The pi-switch side of the SDK's bus: it carries the plugin's records to the
 * web and the web's answers back, and caches every open request it has seen so
 * a server asking `plugin.listPending` gets the instance's open interactions.
 *
 * Nothing here reads a payload: the interaction envelope is opaque at this
 * layer, exactly as it is on the server.
 */
export class InteractionBridge {
  readonly #events: Bus
  readonly #send: (frame: ExtensionFrame) => void
  /** Open requests by interaction id, in the order the plugins asked. */
  readonly #open = new Map<string, InteractionRequestRecord>()
  #bound = false
  #pendingListener: ((pending: boolean) => void) | undefined
  #announcedPending: boolean | undefined

  constructor(options: InteractionBridgeOptions) {
    this.#events = options.events
    this.#send = options.send
    this.#events.on(INTERACTION_CHANNEL, (data) => this.#handleBusMessage(data))
    this.#events.on(PROBE_CHANNEL, () => this.#announceAvailability())
  }

  /** The session bound to this instance: announce availability and accept asks. */
  handleSessionStart(): void {
    this.#bound = true
    this.#open.clear()
    this.#announcePending()
    this.#announceAvailability()
  }

  /**
   * The session is gone: withdraw availability, so a plugin asking now falls
   * back to its own terminal UI instead of waiting for an answer that cannot come.
   */
  handleSessionShutdown(): void {
    this.#bound = false
    this.#open.clear()
    this.#announcePending()
    this.#events.emit(AVAILABILITY_CHANNEL, { available: false })
  }

  /** How many web clients the server says are attached, relayed to plugins. */
  handlePresence(remoteClients: number): void {
    this.#events.emit(PRESENCE_CHANNEL, { remoteClients })
  }

  /** One browser answer, relayed to the plugin's SDK untouched. */
  handleAnswer(frame: Envelope): boolean {
    if (!this.#bound) return false
    if (!checkRead(pluginInteractionAnswerSchema, frame)) return false
    const { payload } = frame as unknown as PluginInteractionAnswerEvent
    this.#events.emit(INTERACTION_CHANNEL, { type: "answer", answer: payload } satisfies InteractionBusMessage)
    return true
  }

  /** Answer `plugin.listPending` from the cache of requests this instance has seen. */
  handleListPending(_frame: Envelope, requestId: string): boolean {
    this.#send({
      v: PROTOCOL_VERSION,
      type: "plugin.listPending",
      requestId,
      ok: true,
      requests: this.pending(),
    })
    return true
  }

  /** The interactions still open, oldest first: what a browser connecting now should see. */
  pending(): InteractionRequestRecord[] {
    return [...this.#open.values()]
  }

  /** Called with true the first time a request is open and false when the last closes. */
  onPendingChange(listener: (pending: boolean) => void): void {
    this.#pendingListener = listener
    this.#announcedPending = undefined
    this.#announcePending()
  }

  #handleBusMessage(data: unknown): void {
    if (!this.#bound || !isInteractionMessage(data)) return

    if (data.type === "request") {
      // A duplicate open id is the plugin's problem, not the cache's: the SDK
      // refuses it before it reaches the bus, and a repeated record changes nothing.
      if (!this.#open.has(data.request.interactionId)) {
        this.#open.set(data.request.interactionId, data.request)
        this.#announcePending()
      }
      this.#send({ v: PROTOCOL_VERSION, type: "plugin.interaction.request", payload: data.request })
      return
    }

    if (data.type === "result") {
      this.#send({ v: PROTOCOL_VERSION, type: "plugin.interaction.result", payload: data.result })
      return
    }

    if (data.type === "closed") {
      this.#open.delete(data.closed.interactionId)
      this.#announcePending()
      this.#send({ v: PROTOCOL_VERSION, type: "plugin.interaction.closed", payload: data.closed })
    }
  }

  #announceAvailability(): void {
    this.#events.emit(AVAILABILITY_CHANNEL, { available: this.#bound })
  }

  #announcePending(): void {
    const pending = this.#open.size > 0
    if (pending === this.#announcedPending) return
    this.#announcedPending = pending
    this.#pendingListener?.(pending)
  }
}
