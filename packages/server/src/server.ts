import { Hono } from "hono"
import {
  ChunkAssembler,
  PROTOCOL_VERSION,
  PROTOCOL_CLOSE_CODE,
  checkRead,
  cmdAbortRequestSchema,
  cmdAbortSchema,
  cmdConfigRequestSchema,
  cmdConfigSchema,
  cmdInfoRequestSchema,
  cmdInfoSchema,
  cmdPromptRequestSchema,
  cmdPromptSchema,
  cmdSessionListRequestSchema,
  cmdSessionListSchema,
  cmdSessionRequestSchema,
  cmdSessionSchema,
  cmdSessionTreeRequestSchema,
  cmdSessionTreeSchema,
  completionListEventSchema,
  completionListRequestSchema,
  completionQueryRelaySchema,
  completionQueryRequestSchema,
  completionResultsEventSchema,
  encodeChunked,
  helloExtensionSchema,
  helloWebSchema,
  historyBlobErrorReplySchema,
  historyBlobReplySchema,
  historyBlobRequestSchema,
  historyPageErrorReplySchema,
  historyPageReplySchema,
  historyPageRequestSchema,
  historySubscribeSchema,
  instanceUpdateRequestSchema,
  isPluginFrame,
  PLUGIN_LIST_PENDING_TYPE,
  pluginListPendingReplySchema,
  pluginListPendingRequestSchema,
  protocolRangeSchema,
  protocolSupportsVersion,
  readIncoming,
  resAbortEventSchema,
  resErrorEventSchema,
  resPromptEventSchema,
  resSessionEventSchema,
  resSessionListEventSchema,
  resSessionTreeEventSchema,
  resConfigEventSchema,
  resInfoEventSchema,
  sessionEventSchemaFor,
  type CommandFrame,
  type CompletionListEvent,
  type CompletionQueryRelay,
  type CompletionQueryRequest,
  type CompletionResultsEvent,
  type Envelope,
  type HelloExtension,
  type HelloRejected,
  type HistoryPageErrorReply,
  type HistoryPageReply,
  type HistoryRequest,
  type PluginEvent,
  type PluginListPendingFrame,
  type PluginListPendingRelay,
  type PluginListPendingRequest,
  type PluginListPendingReply,
  type PluginRelay,
  type ProtocolRange,
  type RelayedRequest,
  type ResponseFrame,
  type ServerFrame,
  type SessionEvent,
} from "@piswitch/protocol"
import { FanoutSocket, FANOUT_DROP_AFTER_MS, FANOUT_PAUSE_BYTES } from "./backpressure"
import { createHub, type Hub, type HubClient } from "./hub"
import { createServerTransport, type ServerTransportSocket } from "./transport"
import { embeddedWebAssets, type EmbeddedFile, type WebAssets } from "./web-assets"

export { createHub } from "./hub"
export type { Hub, HubClient, InstanceRegistration } from "./hub"

export interface ServerOptions {
  token: string
  hostname?: string
  port?: number
  /** Extra browser origins allowed to open the unauthenticated web socket. */
  allowOrigins?: string[]
  /** Directory containing the built web app (`index.html` + assets). */
  webDistDir?: string
  /**
   * The web build inside this process, from `Bun.embeddedFiles` of a compiled
   * binary. Defaults to what this process carries, so a `build:binary` needs no
   * flag; passing `undefined` explicitly keeps the disk fallback.
   */
  webAssets?: WebAssets | undefined
  /** Defaults to 30 s: three missed 10 s heartbeats. */
  staleAfterMs?: number
  /** Defaults to 5 min stale before gone. */
  goneAfterMs?: number
  logLevel?: "silent" | "info" | "debug" | "trace"
  /** Defaults to 4 MiB: a web subscriber above this pauses until `drain`. */
  fanoutPauseBytes?: number
  /** Defaults to 30 s: a paused subscriber is disconnected after this. */
  fanoutDropAfterMs?: number
}

export interface RunningServer {
  port: number
  httpUrl: string
  origin: string
  hub: Hub
  stop(): Promise<void>
}

interface SocketData {
  role: "extension" | "web"
  hello: boolean
  instanceId?: string
  client?: HubClient
  unsubscribe?: () => void
  /** The instance this browser watches, and how to stop watching it. */
  unwatch?: () => void
  watched?: string
  transport?: ServerTransportSocket
  /** The web hop's chunking and backpressure outbox; absent on the extension hop. */
  fanout?: FanoutSocket
  assembler?: ChunkAssembler
}

/**
 * One relayed history request: the server holds only where to send the answer.
 * The client owns the deadline (#4); the server relays and forgets.
 */
interface PendingRequest {
  requester: Bun.ServerWebSocket<SocketData>
  instanceId: string
}

function isHistoryRequest(type: string): boolean {
  return type === "history.page" || type === "history.blob.get"
}

function isWebSocketUpgrade(request: Request): boolean {
  return request.headers.get("upgrade")?.toLowerCase() === "websocket"
}

/**
 * The two codes a cut connection leaves behind: 1005 when the peer sent no
 * status, 1006 when the transport failed. Every other code — 1000 for a clean
 * exit and this server's own 44xx refusals — is a close the machine meant, and
 * the instance goes at once.
 */
function isDropped(code: number): boolean {
  return code === 1005 || code === 1006
}

function hasValidToken(request: Request, token: string): boolean {
  return request.headers.get("authorization") === `Bearer ${token}`
}

function isAllowedOrigin(request: Request, url: URL, allowOrigins: string[]): boolean {
  const origin = request.headers.get("origin")
  if (!origin) return false
  return origin === url.origin || allowOrigins.includes(origin)
}

function contentType(fileType: string): string {
  return fileType || "application/octet-stream"
}

type WireSchema = Parameters<typeof checkRead>[0] & { properties?: Record<string, unknown> }

interface CommandRoute {
  requestSchema: WireSchema
  commandSchema: WireSchema
}

const COMMAND_ROUTES: Record<CommandFrame["type"], CommandRoute> = {
  "cmd.prompt": { requestSchema: cmdPromptRequestSchema, commandSchema: cmdPromptSchema },
  "cmd.abort": { requestSchema: cmdAbortRequestSchema, commandSchema: cmdAbortSchema },
  "cmd.session": { requestSchema: cmdSessionRequestSchema, commandSchema: cmdSessionSchema },
  "cmd.session_list": { requestSchema: cmdSessionListRequestSchema, commandSchema: cmdSessionListSchema },
  "cmd.session_tree": { requestSchema: cmdSessionTreeRequestSchema, commandSchema: cmdSessionTreeSchema },
  "cmd.config": { requestSchema: cmdConfigRequestSchema, commandSchema: cmdConfigSchema },
  "cmd.info": { requestSchema: cmdInfoRequestSchema, commandSchema: cmdInfoSchema },
}

const RESPONSE_EVENT_SCHEMAS: Record<ResponseFrame["type"], WireSchema> = {
  "res.prompt": resPromptEventSchema,
  "res.abort": resAbortEventSchema,
  "res.error": resErrorEventSchema,
  "res.session": resSessionEventSchema,
  "res.session_list": resSessionListEventSchema,
  "res.session_tree": resSessionTreeEventSchema,
  "res.config": resConfigEventSchema,
  "res.info": resInfoEventSchema,
}

function lookupEntry<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined
}

/** Copy only properties declared on `schema`, dropping `instanceId` or unknown reader fields. */
function pickSchemaFields(schema: WireSchema, source: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(schema.properties ?? {})) {
    const value = source[key]
    if (value !== undefined) out[key] = value
  }
  return out
}

export function startServer(options: ServerOptions): RunningServer {
  if (!options.token) throw new Error("PISWITCH_TOKEN is required")

  const hostname = options.hostname ?? "127.0.0.1"
  const allowOrigins = options.allowOrigins ?? []
  const webDistDir = options.webDistDir ?? new URL("../../web/dist", import.meta.url).pathname
  const embeddedWeb = "webAssets" in options ? options.webAssets : embeddedWebAssets(Bun.embeddedFiles as EmbeddedFile[] | undefined)
  const logLevel = options.logLevel ?? "info"
  const startedAt = Date.now()

  const shouldLog = (level: "info" | "debug" | "trace") => {
    if (logLevel === "silent") return false
    if (logLevel === "info") return level === "info"
    if (logLevel === "debug") return level === "info" || level === "debug"
    return true
  }

  const log = (level: "info" | "debug" | "trace", event: string, fields: Record<string, unknown> = {}) => {
    if (!shouldLog(level)) return
    process.stderr.write(`${JSON.stringify({ level, event, at: new Date().toISOString(), ...fields })}\n`)
  }

  const hub = createHub({
    staleAfterMs: options.staleAfterMs,
    goneAfterMs: options.goneAfterMs,
  })

  const pending = new Map<string, PendingRequest>()
  const pendingKey = (instanceId: string, requestId: string) => `${instanceId}\u0000${requestId}`

  const app = new Hono()

  app.get("/healthz", (context) => {
    return context.json({
      ok: true,
      instances: hub.instanceCount(),
      uptime: Math.floor((Date.now() - startedAt) / 1000),
    })
  })

  async function serveAsset(pathname: string): Promise<Response> {
    const segments = pathname.split("/").filter(Boolean)
    if (segments.some((segment) => segment === "..")) {
      return new Response("Not found", { status: 404 })
    }

    const relative = segments.length === 0 ? "index.html" : segments.join("/")

    // A compiled binary carries the web build inside it; a dev run has none and
    // reads `--web-dist` from disk. The compiled copy is complete, so it never
    // half-falls-back to a directory that may hold a stale build.
    if (embeddedWeb) {
      const embedded = embeddedWeb.get(relative) ?? (/\.[^/]+$/.test(relative) ? undefined : embeddedWeb.index)
      if (!embedded) return new Response("Not found", { status: 404 })
      return new Response(embedded, { headers: { "content-type": contentType(embedded.type) } })
    }

    const candidate = Bun.file(`${webDistDir}/${relative}`)
    if (await candidate.exists()) {
      return new Response(candidate, { headers: { "content-type": contentType(candidate.type) } })
    }

    if (/\.[^/]+$/.test(relative)) {
      return new Response("Not found", { status: 404 })
    }

    const index = Bun.file(`${webDistDir}/index.html`)
    if (await index.exists()) {
      return new Response(index, { headers: { "content-type": "text/html; charset=utf-8" } })
    }

    return new Response("PiSwitch web build not found", { status: 503 })
  }

  app.get("*", (context) => serveAsset(new URL(context.req.url).pathname))

  const server = Bun.serve<SocketData>({
    hostname,
    port: options.port ?? 7777,
    fetch(request, bunServer) {
      const url = new URL(request.url)

      if (url.pathname === "/ext") {
        if (!hasValidToken(request, options.token)) {
          log("info", "upgrade.rejected", { path: url.pathname, status: 401 })
          return new Response("Unauthorized", { status: 401 })
        }
        if (!isWebSocketUpgrade(request)) {
          return new Response("Expected WebSocket", { status: 426 })
        }
        const upgraded = bunServer.upgrade(request, {
          data: { role: "extension", hello: false },
        })
        if (upgraded) {
          log("info", "upgrade.accepted", { path: url.pathname, role: "extension" })
          return undefined
        }
        return new Response("Upgrade failed", { status: 400 })
      }

      if (isWebSocketUpgrade(request) && (url.pathname === "/" || url.pathname === "/web")) {
        if (!isAllowedOrigin(request, url, allowOrigins)) {
          log("info", "upgrade.rejected", {
            path: url.pathname,
            status: 403,
            origin: request.headers.get("origin"),
          })
          return new Response("Forbidden", { status: 403 })
        }
        const upgraded = bunServer.upgrade(request, {
          data: { role: "web", hello: false },
        })
        if (upgraded) {
          log("info", "upgrade.accepted", { path: url.pathname, role: "web" })
          return undefined
        }
        return new Response("Upgrade failed", { status: 400 })
      }

      return app.fetch(request)
    },
    websocket: {
      // Compression is opt-in in Bun and a send does not compress unless asked,
      // so both the negotiated threshold and the per-send flag are explicit.
      perMessageDeflate: { compress: "64KB", decompress: "shared" },
      maxPayloadLength: 16 * 1024 * 1024,
      open(socket) {
        const transport = createServerTransport(socket)
        socket.data.transport = transport
        socket.data.assembler = new ChunkAssembler()

        if (socket.data.role === "web") {
          socket.data.fanout = new FanoutSocket(transport, {
            pauseAfterBytes: options.fanoutPauseBytes ?? FANOUT_PAUSE_BYTES,
            dropAfterMs: options.fanoutDropAfterMs ?? FANOUT_DROP_AFTER_MS,
            onDrop: () => socket.data.unsubscribe?.(),
          })
        }
      },
      message(socket, message) {
        handleFrame(socket, message)
      },
      close(socket, code, reason) {
        if (socket.data.unsubscribe) socket.data.unsubscribe()
        socket.data.unwatch?.()
        socket.data.unwatch = undefined
        for (const [key, request] of pending) {
          if (request.requester === socket) pending.delete(key)
        }

        const instanceId = socket.data.instanceId
        const client = socket.data.client
        if (socket.data.role !== "extension" || !instanceId || !client) return

        if (isDropped(code)) {
          // The machine did not say goodbye: it stays listed, read-only, until
          // it comes back or the grace window runs out.
          hub.drop(instanceId, client)
          log("info", "instance.dropped", { instanceId, code })
          return
        }

        hub.leave(instanceId, reason || "socket_closed", client)
        log("info", "instance.left", {
          instanceId,
          reason: reason || "socket_closed",
          code,
        })
      },
      drain(socket) {
        socket.data.transport?.notifyDrain()
      },
    },
  })

  /**
   * One logical frame, one socket. The web hop's outbox owns chunking and the
   * pause/drain gate; the extension hop is chunked straight onto its transport.
   */
  function send(
    socket: Bun.ServerWebSocket<SocketData>,
    frame: ServerFrame | CommandFrame | RelayedRequest | PluginRelay,
  ) {
    if (socket.data.fanout) {
      socket.data.fanout.send(frame)
      return
    }

    const transport = socket.data.transport
    if (!transport) return
    try {
      for (const piece of encodeChunked(frame)) transport.send(piece, { compress: true })
    } catch {
      socket.close(1011, "send_failed")
    }
  }

  function closeForProtocolMismatch(socket: Bun.ServerWebSocket<SocketData>) {
    socket.close(PROTOCOL_CLOSE_CODE, "protocol_unsupported")
  }

  function handleHello(socket: Bun.ServerWebSocket<SocketData>, frame: Envelope) {
    if (frame.role === "extension") {
      if (
        checkRead(protocolRangeSchema, frame.protocol) &&
        !protocolSupportsVersion(frame.protocol as ProtocolRange)
      ) {
        closeForProtocolMismatch(socket)
        return
      }
      if (!checkRead(helloExtensionSchema, frame)) {
        socket.close(4400, "invalid_hello")
        return
      }
      const hello = frame as unknown as HelloExtension

      const client: HubClient = {
        send: (out) => send(socket, out),
      }
      const result = hub.join(
        {
          instanceId: hello.instanceId,
          machine: hello.machine,
          cwd: hello.cwd,
          name: hello.name,
          ...(hello.model !== undefined ? { model: hello.model } : {}),
        },
        client,
      )

      if (!result.ok) {
        const rejected: HelloRejected = {
          v: 1,
          type: "hello",
          ok: false,
          code: result.code,
        }
        send(socket, rejected)
        socket.close(4409, result.code)
        return
      }

      socket.data.hello = true
      socket.data.instanceId = hello.instanceId
      socket.data.client = client
      log("info", "instance.joined", {
        instanceId: hello.instanceId,
        machineId: hello.machine.id,
        cwd: hello.cwd.path,
      })
      return
    }

    if (frame.role === "web") {
      if (
        checkRead(protocolRangeSchema, frame.protocol) &&
        !protocolSupportsVersion(frame.protocol as ProtocolRange)
      ) {
        closeForProtocolMismatch(socket)
        return
      }
      if (!checkRead(helloWebSchema, frame)) {
        socket.close(4400, "invalid_hello")
        return
      }

      const client: HubClient = {
        send: (out) => send(socket, out),
      }
      const snapshot = hub.list()
      socket.data.hello = true
      socket.data.client = client
      socket.data.unsubscribe = hub.subscribe(client)
      send(socket, snapshot)
      return
    }

    socket.close(4400, "invalid_hello")
  }

  function rejectVanishedInstance(
    socket: Bun.ServerWebSocket<SocketData>,
    instanceId: string,
    requestId: string,
  ) {
    send(socket, {
      v: 1,
      type: "res.error",
      instanceId,
      requestId,
      code: "instance_not_found",
    })
  }

  /** A browser command is validated, stripped of `instanceId`, and relayed to the owning instance. */
  function handleWebCommand(socket: Bun.ServerWebSocket<SocketData>, frame: Envelope) {
    const reply = socket.data.client
    if (!reply) return
    const route = lookupEntry(COMMAND_ROUTES, frame.type)
    if (!route || !checkRead(route.requestSchema, frame)) return

    const instanceId = frame.instanceId as string
    const requestId = frame.requestId as string
    const command = pickSchemaFields(route.commandSchema, frame) as unknown as CommandFrame
    if (!hub.command(instanceId, command, reply)) {
      rejectVanishedInstance(socket, instanceId, requestId)
    }
  }

  /** An extension response is validated, stamped with its instance, and routed to the asking browser. */
  function handleExtensionResponse(socket: Bun.ServerWebSocket<SocketData>, frame: Envelope) {
    const instanceId = socket.data.instanceId
    if (!instanceId) return
    const schema = lookupEntry(RESPONSE_EVENT_SCHEMAS, frame.type)
    if (!schema || !checkRead(schema, frame)) return

    const response = {
      ...pickSchemaFields(schema, frame),
      instanceId,
    } as unknown as ResponseFrame
    hub.respond(response)
  }

  function handleFrame(socket: Bun.ServerWebSocket<SocketData>, message: string | Buffer) {
    const assembler = (socket.data.assembler ??= new ChunkAssembler())
    const read = readIncoming(message, assembler)
    if (read === null) return
    if (!read.ok) {
      socket.close(4400, read.code)
      return
    }

    const frame = read.frame
    if (frame.v !== PROTOCOL_VERSION) {
      closeForProtocolMismatch(socket)
      return
    }

    if (!socket.data.hello) {
      if (frame.type !== "hello") {
        socket.close(4400, "expected_hello")
        return
      }
      handleHello(socket, frame)
      return
    }

    if (frame.type === "heartbeat" && socket.data.role === "extension" && socket.data.instanceId) {
      hub.touch(socket.data.instanceId)
      return
    }

    if (frame.type === "instance.updated" && socket.data.role === "extension" && socket.data.instanceId) {
      if (checkRead(instanceUpdateRequestSchema, frame)) {
        // A machine rename renames every instance the machine hosts; a session
        // rename renames the one this socket is.
        if (frame.machine) hub.renameMachine(socket.data.instanceId, frame.machine)
        else hub.rename(socket.data.instanceId, frame.name, frame.model)
      }
      return
    }

    if (frame.type === "completion.list" && socket.data.role === "web") {
      if (checkRead(completionListRequestSchema, frame)) {
        // The extension re-reads pi and answers with the list frame it writes.
        hub.forward(frame.instanceId as string, { v: PROTOCOL_VERSION, type: "completion.list" })
      }
      return
    }

    if (
      frame.type === "completion.list" &&
      socket.data.role === "extension" &&
      socket.data.instanceId
    ) {
      // The extension pushes its bounded lists; the server stamps and fans out.
      if (checkRead(completionListEventSchema, frame)) {
        hub.publishCompletion(socket.data.instanceId, frame as unknown as CompletionListEvent)
      }
      return
    }

    if (frame.type === "completion.query" && socket.data.role === "web") {
      relayCompletionQuery(socket, frame)
      return
    }

    if (frame.type === "completion.results" && socket.data.role === "extension" && socket.data.instanceId) {
      relayCompletionResults(socket, frame)
      return
    }

    if (frame.type.startsWith("session.") && socket.data.role === "extension" && socket.data.instanceId) {
      // The extension projects; the server only relays what it is given, and only
      // for a frame this version defines. Unknown session types are ignored.
      const schema = sessionEventSchemaFor(frame.type)
      if (schema && checkRead(schema, frame)) {
        hub.publish(socket.data.instanceId, frame as unknown as SessionEvent)
      }
      return
    }

    if (frame.type.startsWith("cmd.") && socket.data.role === "web") {
      handleWebCommand(socket, frame)
      return
    }

    if (frame.type.startsWith("res.") && socket.data.role === "extension") {
      handleExtensionResponse(socket, frame)
      return
    }

    if (socket.data.role === "web" && frame.type === "history.subscribe") {
      if (!checkRead(historySubscribeSchema, frame)) return
      const instanceId = frame.instanceId as string
      const client = socket.data.client
      if (client && socket.data.watched !== instanceId) {
        socket.data.unwatch?.()
        socket.data.watched = instanceId
        socket.data.unwatch = hub.watch(instanceId, client)
      }
      const snapshot = hub.snapshot(instanceId)
      if (snapshot) send(socket, snapshot)
      return
    }

    if (socket.data.role === "web" && isHistoryRequest(frame.type)) {
      relayToInstance(socket, frame)
      return
    }

    // The plugin family is opaque: the server stamps it and moves it, and never
    // reads `payload`, so a new capability adds zero server code.
    if (isPluginFrame(frame.type) && socket.data.role === "extension" && socket.data.instanceId) {
      if (frame.type === PLUGIN_LIST_PENDING_TYPE) {
        relayListPendingReply(socket, frame)
        return
      }
      if (!Object.hasOwn(frame, "payload")) return
      hub.publishPlugin(socket.data.instanceId, {
        v: PROTOCOL_VERSION,
        type: frame.type,
        payload: frame.payload,
      })
      return
    }

    if (isPluginFrame(frame.type) && socket.data.role === "web") {
      if (frame.type === PLUGIN_LIST_PENDING_TYPE) {
        relayListPendingRequest(socket, frame)
        return
      }
      relayPluginToInstance(socket, frame)
      return
    }

    if (socket.data.role === "extension" && socket.data.instanceId && isHistoryRequest(frame.type)) {
      relayToRequester(socket, frame)
      return
    }

    // Readers ignore frames they do not understand within a major version.
  }

  function rejectRelayInstanceNotFound(
    socket: Bun.ServerWebSocket<SocketData>,
    type: HistoryRequest["type"] | typeof PLUGIN_LIST_PENDING_TYPE,
    instanceId: string,
    requestId: string,
  ) {
    send(socket, {
      v: PROTOCOL_VERSION,
      type,
      requestId,
      instanceId,
      ok: false,
      code: "instance_not_found",
    })
  }

  function forwardWithPending(
    socket: Bun.ServerWebSocket<SocketData>,
    instanceId: string,
    requestId: string,
    relay: RelayedRequest | PluginRelay,
    onVanished: () => void,
  ) {
    if (!hub.forward(instanceId, relay)) {
      onVanished()
      return
    }
    pending.set(pendingKey(instanceId, requestId), { requester: socket, instanceId })
  }

  function takePending(instanceId: string, requestId: string): PendingRequest | undefined {
    const key = pendingKey(instanceId, requestId)
    const request = pending.get(key)
    if (!request) return undefined
    pending.delete(key)
    return request
  }

  /**
   * Hand a browser's `@` query to the machine that owns the session, with the
   * id stripped off the extension hop. An instance this server does not hold is
   * answered now, not waited on, through the shared `res.error` shape.
   */
  function relayCompletionQuery(socket: Bun.ServerWebSocket<SocketData>, frame: Envelope) {
    if (!checkRead(completionQueryRequestSchema, frame)) return
    const request = frame as unknown as CompletionQueryRequest

    const relay: CompletionQueryRelay = {
      v: PROTOCOL_VERSION,
      type: "completion.query",
      requestId: request.requestId,
      prefix: request.prefix,
    }
    forwardWithPending(socket, request.instanceId, request.requestId, relay, () =>
      rejectVanishedInstance(socket, request.instanceId, request.requestId),
    )
  }

  /** Hand the machine's file results back to the browser that asked, stamped with the instance. */
  function relayCompletionResults(socket: Bun.ServerWebSocket<SocketData>, frame: Envelope) {
    const instanceId = socket.data.instanceId
    if (!instanceId) return
    if (!checkRead(completionResultsEventSchema, frame)) return

    const event = frame as unknown as CompletionResultsEvent
    const request = takePending(instanceId, event.requestId)
    if (!request) return

    send(request.requester, {
      v: PROTOCOL_VERSION,
      type: "completion.results",
      instanceId,
      requestId: event.requestId,
      items: event.items,
      truncated: event.truncated,
    })
  }

  /**
   * Hand a browser's `plugin.listPending` to the machine that owns the session,
   * so the extension answers from the cache of requests it has seen. The request
   * id is kept here: the reply goes back to this browser only.
   */
  function relayListPendingRequest(socket: Bun.ServerWebSocket<SocketData>, frame: Envelope) {
    if (!checkRead(pluginListPendingRequestSchema, frame)) return
    const request = frame as unknown as PluginListPendingRequest

    const relay: PluginListPendingRelay = {
      v: PROTOCOL_VERSION,
      type: PLUGIN_LIST_PENDING_TYPE,
      requestId: request.requestId,
    }
    forwardWithPending(socket, request.instanceId, request.requestId, relay, () =>
      rejectRelayInstanceNotFound(socket, PLUGIN_LIST_PENDING_TYPE, request.instanceId, request.requestId),
    )
  }

  /** The machine's `plugin.listPending` answer, stamped with the instance for the browser. */
  function relayListPendingReply(socket: Bun.ServerWebSocket<SocketData>, frame: Envelope) {
    const instanceId = socket.data.instanceId
    if (!instanceId || typeof frame.requestId !== "string") return
    if (!checkRead(pluginListPendingReplySchema, frame)) return

    // The hub writes one `plugin.listPending` of its own after a reattach; that
    // answer corrects the open set rather than being relayed to a browser.
    if (hub.reconcilePending(instanceId, frame as unknown as PluginListPendingReply)) return

    const request = takePending(instanceId, frame.requestId)
    if (!request) return

    send(request.requester, {
      ...(frame as unknown as PluginListPendingReply),
      instanceId,
    } as PluginListPendingFrame)
  }

  /**
   * A browser's plugin event goes to the owning extension socket, stripped of the
   * instance id: on that hop the socket is the instance. The payload crosses
   * untouched — the server cannot tell one capability from another.
   */
  function relayPluginToInstance(socket: Bun.ServerWebSocket<SocketData>, frame: Envelope) {
    const instanceId = frame.instanceId
    if (typeof instanceId !== "string") return

    const relay: PluginEvent = { v: PROTOCOL_VERSION, type: frame.type, payload: frame.payload }
    if (hub.forward(instanceId, relay)) return

    // The card is waiting on a verdict, so fail it now with the attempt id the
    // browser minted inside the opaque payload rather than let it hang.
    const attempt = (frame.payload as { requestId?: unknown } | null)?.requestId
    if (typeof attempt === "string") rejectVanishedInstance(socket, instanceId, attempt)
  }

  /**
   * Hand a browser's history request to the machine that owns the session. An
   * instance this server does not hold is answered now, not waited on.
   */
  function relayToInstance(socket: Bun.ServerWebSocket<SocketData>, frame: Envelope) {
    const schema = frame.type === "history.page" ? historyPageRequestSchema : historyBlobRequestSchema
    if (!checkRead(schema, frame)) return

    const request = frame as unknown as HistoryRequest
    forwardWithPending(socket, request.instanceId, request.requestId, request, () =>
      rejectRelayInstanceNotFound(socket, request.type, request.instanceId, request.requestId),
    )
  }

  /** Hand the machine's answer back to the browser that asked, stamped with the instance. */
  function relayToRequester(socket: Bun.ServerWebSocket<SocketData>, frame: Envelope) {
    const instanceId = socket.data.instanceId
    if (!instanceId || typeof frame.requestId !== "string") return

    const failed = frame.ok === false
    const schema =
      frame.type === "history.page"
        ? failed
          ? historyPageErrorReplySchema
          : historyPageReplySchema
        : failed
          ? historyBlobErrorReplySchema
          : historyBlobReplySchema
    if (!checkRead(schema, frame)) return

    // The hub writes one `history.page` of its own after a reattach; that answer
    // is reconciled into the ring rather than relayed to a browser.
    if (
      frame.type === "history.page" &&
      hub.reconcile(instanceId, frame as unknown as HistoryPageReply | HistoryPageErrorReply)
    ) {
      return
    }

    const request = takePending(instanceId, frame.requestId)
    if (!request) return

    send(request.requester, { ...frame, instanceId } as unknown as ServerFrame)
  }

  const origin = `http://${hostname}:${server.port}`
  log("info", "server.started", { hostname, port: server.port })

  return {
    port: server.port,
    httpUrl: origin,
    origin,
    hub,
    async stop() {
      hub.dispose()
      await server.stop(true)
    },
  }
}
