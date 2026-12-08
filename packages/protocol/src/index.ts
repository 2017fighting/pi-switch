import { Type, type Static, type TSchema } from "typebox"
import { Value } from "typebox/value"

/** The only wire version this package writes. Readers accept exactly this major. */
export const PROTOCOL_VERSION = 1 as const

/** The close code every PiSwitch peer uses for an incompatible protocol range. */
export const PROTOCOL_CLOSE_CODE = 4406

export const cwdSchema = Type.Object(
  {
    path: Type.String(),
    label: Type.String(),
  },
  { additionalProperties: false },
)

export const machineSchema = Type.Object(
  {
    id: Type.String(),
    name: Type.String(),
  },
  { additionalProperties: false },
)

export const instanceStateSchema = Type.Union([Type.Literal("live"), Type.Literal("stale")])

export const instanceViewSchema = Type.Object(
  {
    instanceId: Type.String(),
    name: Type.String(),
    model: Type.Union([Type.String(), Type.Null()]),
    cwd: cwdSchema,
    state: instanceStateSchema,
    hasPendingInteraction: Type.Boolean(),
    seq: Type.Integer(),
  },
  { additionalProperties: false },
)

export const treeCwdSchema = Type.Object(
  {
    cwd: cwdSchema,
    instances: Type.Array(instanceViewSchema),
  },
  { additionalProperties: false },
)

export const treeMachineSchema = Type.Object(
  {
    machine: machineSchema,
    cwds: Type.Array(treeCwdSchema),
  },
  { additionalProperties: false },
)

export const treeSnapshotSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("tree.snapshot"),
    seq: Type.Integer(),
    machines: Type.Array(treeMachineSchema),
  },
  { additionalProperties: false },
)

export const instanceJoinedSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("instance.joined"),
    seq: Type.Integer(),
    machine: machineSchema,
    instance: instanceViewSchema,
  },
  { additionalProperties: false },
)

/**
 * A repaint of one instance's tree entry. `machine` is present only when the
 * machine's own name changed: the heading is drawn from the machine, and the
 * instance view does not carry it.
 */
export const instanceUpdatedSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("instance.updated"),
    seq: Type.Integer(),
    instance: instanceViewSchema,
    machine: Type.Optional(machineSchema),
  },
  { additionalProperties: false },
)

export const instanceStaleSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("instance.stale"),
    seq: Type.Integer(),
    instance: instanceViewSchema,
  },
  { additionalProperties: false },
)

export const instanceLeftSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("instance.left"),
    seq: Type.Integer(),
    instanceId: Type.String(),
    reason: Type.String(),
  },
  { additionalProperties: false },
)

export const protocolRangeSchema = Type.Object(
  {
    min: Type.Integer(),
    max: Type.Integer(),
  },
  { additionalProperties: false },
)

/**
 * How pi took a prompt, forwarded verbatim from pi's own `PromptDisposition`:
 * `started` opened a run, `queued` joined a run already streaming, and
 * `handled` was consumed by an extension command before it became a message.
 */
export const promptDispositionSchema = Type.Union([
  Type.Literal("started"),
  Type.Literal("queued"),
  Type.Literal("handled"),
])

/** What pi does with a prompt that arrives during a run. */
export const streamingBehaviorSchema = Type.Union([Type.Literal("steer"), Type.Literal("followUp")])

/** One image the browser attaches to a prompt; pi's own `ImageContent` shape. */
export const promptAttachmentSchema = Type.Object(
  {
    type: Type.Literal("image"),
    data: Type.String(),
    mimeType: Type.String(),
  },
  { additionalProperties: false },
)

const promptFields: SessionPayload = {
  requestId: Type.String(),
  text: Type.String(),
  attachments: Type.Optional(Type.Array(promptAttachmentSchema)),
  streamingBehavior: Type.Optional(streamingBehaviorSchema),
  expand: Type.Literal(true),
}

/** A web request: the browser hop carries the target instance. */
export const cmdPromptRequestSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("cmd.prompt"), instanceId: Type.String(), ...promptFields },
  { additionalProperties: false },
)

/** The same prompt on the extension hop: the socket is the instance. */
export const cmdPromptSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("cmd.prompt"), ...promptFields },
  { additionalProperties: false },
)

const abortFields: SessionPayload = { requestId: Type.String() }

export const cmdAbortRequestSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("cmd.abort"), instanceId: Type.String(), ...abortFields },
  { additionalProperties: false },
)

export const cmdAbortSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("cmd.abort"), ...abortFields },
  { additionalProperties: false },
)

/** An extension response before the server stamps the instance and the reply target. */
export const resPromptEventSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("res.prompt"),
    requestId: Type.String(),
    ok: Type.Literal(true),
    disposition: promptDispositionSchema,
  },
  { additionalProperties: false },
)

export const resAbortEventSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("res.abort"),
    requestId: Type.String(),
    ok: Type.Boolean(),
  },
  { additionalProperties: false },
)

export const resErrorEventSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("res.error"),
    requestId: Type.String(),
    code: Type.String(),
  },
  { additionalProperties: false },
)

const responseFields: SessionPayload = { requestId: Type.String() }

/** The server fans a response out stamped with the instance it was answered for. */
export const resPromptSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("res.prompt"),
    instanceId: Type.String(),
    ...responseFields,
    ok: Type.Literal(true),
    disposition: promptDispositionSchema,
  },
  { additionalProperties: false },
)

export const resAbortSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("res.abort"),
    instanceId: Type.String(),
    ...responseFields,
    ok: Type.Boolean(),
  },
  { additionalProperties: false },
)

export const resErrorSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("res.error"),
    instanceId: Type.String(),
    ...responseFields,
    code: Type.String(),
  },
  { additionalProperties: false },
)

/**
 * The session lifecycle a browser may drive on a running pi: `/new`, `/resume`,
 * `/tree`, `/fork`, `/clone`, `/reload` and `/quit`. Each is a structured
 * command — never text — because pi's built-in commands do not execute when
 * sent as a prompt.
 */
export const sessionActionSchema = Type.Union([
  Type.Literal("new"),
  Type.Literal("resume"),
  Type.Literal("tree"),
  Type.Literal("fork"),
  Type.Literal("clone"),
  Type.Literal("reload"),
  Type.Literal("quit"),
])

/** The field a lifecycle action must name to have anything to act on. */
export type SessionTargetField = "sessionPath" | "entryId"

/**
 * Which target an action names, or undefined when it needs none. `/resume`
 * switches to a session file; `/tree`, `/fork` and `/clone` move to an entry.
 */
export function sessionTargetField(action: SessionAction): SessionTargetField | undefined {
  if (action === "resume") return "sessionPath"
  if (action === "tree" || action === "fork") return "entryId"
  return undefined
}

/** True when the action needs a target the command does not carry. */
export function sessionTargetMissing(command: {
  action: SessionAction
  sessionPath?: string
  entryId?: string
}): boolean {
  const field = sessionTargetField(command.action)
  if (!field) return false
  return !command[field]
}

const lifecycleFields: SessionPayload = {
  requestId: Type.String(),
  action: sessionActionSchema,
  /** The session file `/resume` switches to. */
  sessionPath: Type.Optional(Type.String()),
  /** The entry `/tree` moves to and `/fork` or `/clone` branch from. */
  entryId: Type.Optional(Type.String()),
}

/** A lifecycle command from the browser hop: it names the instance it acts on. */
export const cmdSessionRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("cmd.session"),
    instanceId: Type.String(),
    ...lifecycleFields,
  },
  { additionalProperties: false },
)

/** The same command on the extension hop: the socket is the instance. */
export const cmdSessionSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("cmd.session"), ...lifecycleFields },
  { additionalProperties: false },
)

const lifecycleOutcomeFields: SessionPayload = {
  requestId: Type.String(),
  ok: Type.Literal(true),
  action: sessionActionSchema,
  /** pi refused the replacement (an extension or hook cancelled it); nothing moved. */
  cancelled: Type.Boolean(),
}

/** What the extension reports about a lifecycle action, before the server stamps it. */
export const resSessionEventSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("res.session"), ...lifecycleOutcomeFields },
  { additionalProperties: false },
)

export const resSessionSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("res.session"),
    instanceId: Type.String(),
    ...lifecycleOutcomeFields,
  },
  { additionalProperties: false },
)

/**
 * One session a `/resume` picker can switch to. `name` is pi's own session
 * name; an unnamed session is null and the picker shows `firstMessage` instead.
 */
export const sessionSummarySchema = Type.Object(
  {
    path: Type.String(),
    name: Type.Union([Type.String(), Type.Null()]),
    firstMessage: Type.String(),
    modifiedAt: Type.Integer(),
    messageCount: Type.Integer(),
  },
  { additionalProperties: false },
)

const sessionListFields: SessionPayload = {
  requestId: Type.String(),
  sessions: Type.Array(sessionSummarySchema),
}

/** A browser asks for the sessions `/resume` can switch to on this machine. */
export const cmdSessionListRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("cmd.session_list"),
    instanceId: Type.String(),
    requestId: Type.String(),
  },
  { additionalProperties: false },
)

export const cmdSessionListSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("cmd.session_list"), requestId: Type.String() },
  { additionalProperties: false },
)

export const resSessionListEventSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("res.session_list"), ...sessionListFields },
  { additionalProperties: false },
)

export const resSessionListSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("res.session_list"),
    instanceId: Type.String(),
    ...sessionListFields,
  },
  { additionalProperties: false },
)

// --- configuration commands (#25): model, thinking, compaction, naming, settings ---

/** The everyday configuration a person reaches for on a phone. */
export const configActionSchema = Type.Union([
  Type.Literal("model"),
  Type.Literal("thinking"),
  Type.Literal("compact"),
  Type.Literal("name"),
  Type.Literal("settings"),
])

export type ConfigAction = Static<typeof configActionSchema>

const configRequestFields = {
  requestId: Type.String(),
  action: configActionSchema,
  /** `provider/model` for `model`, a level for `thinking`, a name for `name`. */
  value: Type.Optional(Type.String()),
  /** Free text for `compact`. */
  instructions: Type.Optional(Type.String()),
}

export const cmdConfigRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("cmd.config"),
    instanceId: Type.String(),
    ...configRequestFields,
  },
  { additionalProperties: false },
)

export const cmdConfigSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("cmd.config"), ...configRequestFields },
  { additionalProperties: false },
)

const configOutcomeFields = {
  requestId: Type.String(),
  action: configActionSchema,
  ok: Type.Boolean(),
  /** Why it failed, when it did. */
  error: Type.Optional(Type.String()),
  /** The value now in effect (`model`, `thinking`, `name`). */
  value: Type.Optional(Type.String()),
  /** The `/settings` readout: redacted JSON text, so the schema stays flat. */
  settingsText: Type.Optional(Type.String()),
}

/** What the extension reports, before the server stamps it. */
export const resConfigEventSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("res.config"), ...configOutcomeFields },
  { additionalProperties: false },
)

export const resConfigSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("res.config"),
    instanceId: Type.String(),
    ...configOutcomeFields,
  },
  { additionalProperties: false },
)

// --- information commands (#26): statistics and export ---

/**
 * The information commands a browser can ask for. `/changelog`, `/hotkeys`,
 * `/share` and `/import` are deliberately absent: pi exposes no extension API
 * for their content or side effects, so they stay terminal-only and the browser
 * refuses them with that reason rather than inventing a source.
 */
export const infoActionSchema = Type.Union([Type.Literal("session"), Type.Literal("export")])

export type InfoAction = Static<typeof infoActionSchema>

export const cmdInfoRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("cmd.info"),
    instanceId: Type.String(),
    requestId: Type.String(),
    action: infoActionSchema,
  },
  { additionalProperties: false },
)

export const cmdInfoSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("cmd.info"), requestId: Type.String(), action: infoActionSchema },
  { additionalProperties: false },
)

const infoOutcomeFields = {
  requestId: Type.String(),
  action: infoActionSchema,
  ok: Type.Boolean(),
  error: Type.Optional(Type.String()),
  /** The `/session` readout, plain text. */
  text: Type.Optional(Type.String()),
  /** The `/export` document, and the name the browser saves it under. */
  html: Type.Optional(Type.String()),
  filename: Type.Optional(Type.String()),
}

export const resInfoEventSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("res.info"), ...infoOutcomeFields },
  { additionalProperties: false },
)

export const resInfoSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("res.info"), instanceId: Type.String(), ...infoOutcomeFields },
  { additionalProperties: false },
)

/**
 * One entry of the session tree a `/tree` picker moves around in. `depth` is how
 * deep the entry sits in pi's tree, so a picker can indent a branch; `preview`
 * is the text a person recognises the entry by, capped by the extension.
 */
export const sessionTreeEntrySchema = Type.Object(
  {
    entryId: Type.String(),
    parentId: Type.Union([Type.String(), Type.Null()]),
    kind: Type.String(),
    role: Type.Union([Type.String(), Type.Null()]),
    depth: Type.Integer({ minimum: 0 }),
    preview: Type.String(),
    at: Type.Integer(),
  },
  { additionalProperties: false },
)

const sessionTreeFields: SessionPayload = {
  requestId: Type.String(),
  leafId: Type.Union([Type.String(), Type.Null()]),
  entries: Type.Array(sessionTreeEntrySchema),
}

/** A browser asks for the session tree `/tree`, `/fork` and `/clone` pick from. */
export const cmdSessionTreeRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("cmd.session_tree"),
    instanceId: Type.String(),
    requestId: Type.String(),
  },
  { additionalProperties: false },
)

export const cmdSessionTreeSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("cmd.session_tree"), requestId: Type.String() },
  { additionalProperties: false },
)

export const resSessionTreeEventSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("res.session_tree"), ...sessionTreeFields },
  { additionalProperties: false },
)

export const resSessionTreeSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("res.session_tree"),
    instanceId: Type.String(),
    ...sessionTreeFields,
  },
  { additionalProperties: false },
)

/**
 * The `piswitch:origin` marker persists which window sent one user message.
 * It is metadata in the session file: written after the user entry exists and
 * naming that entry, and never projected as a transcript record (#16 reads it).
 */
export const ORIGIN_MARKER_TYPE = "piswitch:origin"

export const originMarkerSchema = Type.Object(
  {
    requestId: Type.String(),
    origin: Type.Literal("web"),
    entryId: Type.String(),
  },
  { additionalProperties: false },
)

export const helloWebSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("hello"),
    role: Type.Literal("web"),
    protocol: protocolRangeSchema,
  },
  { additionalProperties: false },
)

export const helloExtensionSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("hello"),
    role: Type.Literal("extension"),
    protocol: protocolRangeSchema,
    instanceId: Type.String(),
    machine: machineSchema,
    cwd: cwdSchema,
    name: Type.String(),
    model: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  },
  { additionalProperties: false },
)

export const helloRejectedSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("hello"),
    ok: Type.Literal(false),
    code: Type.String(),
  },
  { additionalProperties: false },
)

export const heartbeatSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("heartbeat"),
  },
  { additionalProperties: false },
)

/**
 * Presence is server -> extension, never a request: the server counts the web
 * clients watching this instance's socket-bound subscription and tells the
 * machine, which drives the terminal's status line and the SDK's
 * `hasRemoteClient()`. The extension never asks.
 */
export const presenceEventSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("presence.updated"),
    remoteClients: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
)

/**
 * The extension-side rename announcement. The server fans the same type out to
 * web clients with an `instance` object instead of a bare `name`.
 *
 * `machine` is present when the rename is the machine's rather than the
 * session's: it renames every instance the machine hosts, so the tree's machine
 * heading follows the file the other pi processes on that machine re-read.
 */
export const instanceUpdateRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("instance.updated"),
    name: Type.String(),
    model: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    machine: Type.Optional(machineSchema),
  },
  { additionalProperties: false },
)

/**
 * How much of one block body the record projection carries. Thinking, tool
 * results and compaction summaries are cut to this many characters; #16 fetches
 * the full body on demand through `history.blob.get`, so the cap is a budget and
 * not a loss.
 */
export const RECORD_TEXT_CAP = 2000

export interface CappedText {
  text: string
  truncated: boolean
}

/** Cut a block body to the projection budget, reporting whether anything was lost. */
export function capText(value: string, cap = RECORD_TEXT_CAP): CappedText {
  if (value.length <= cap) return { text: value, truncated: false }
  return { text: value.slice(0, cap), truncated: true }
}

export const recordKindSchema = Type.Union([
  Type.Literal("message"),
  Type.Literal("custom"),
  Type.Literal("compaction"),
  Type.Literal("toolCall"),
  Type.Literal("bash"),
  Type.Literal("model_change"),
  Type.Literal("thinking_level_change"),
])

export const recordRoleSchema = Type.Union([
  Type.Literal("user"),
  Type.Literal("assistant"),
  Type.Literal("toolResult"),
  Type.Literal("system"),
  Type.Literal("custom"),
])

export const recordOriginSchema = Type.Union([
  Type.Literal("terminal"),
  Type.Literal("web"),
  Type.Literal("extension"),
])

export const textBlockSchema = Type.Object(
  { type: Type.Literal("text"), text: Type.String() },
  { additionalProperties: false },
)

export const thinkingBlockSchema = Type.Object(
  { type: Type.Literal("thinking"), thinking: Type.String(), truncated: Type.Boolean() },
  { additionalProperties: false },
)

export const toolCallBlockSchema = Type.Object(
  {
    type: Type.Literal("toolCall"),
    toolCallId: Type.String(),
    name: Type.String(),
    input: Type.Unknown(),
  },
  { additionalProperties: false },
)

export const toolResultBlockSchema = Type.Object(
  {
    type: Type.Literal("toolResult"),
    toolCallId: Type.String(),
    toolName: Type.String(),
    text: Type.String(),
    isError: Type.Boolean(),
    truncated: Type.Boolean(),
  },
  { additionalProperties: false },
)

/** Image bytes never ride in a record; the block names the body #16 fetches. */
export const imageBlockSchema = Type.Object(
  { type: Type.Literal("image"), ref: Type.String(), mimeType: Type.String() },
  { additionalProperties: false },
)

export const usageBlockSchema = Type.Object(
  {
    type: Type.Literal("usage"),
    input: Type.Integer(),
    output: Type.Integer(),
    cacheRead: Type.Optional(Type.Integer()),
    cacheWrite: Type.Optional(Type.Integer()),
  },
  { additionalProperties: false },
)

export const recordBlockSchema = Type.Union([
  textBlockSchema,
  thinkingBlockSchema,
  toolCallBlockSchema,
  toolResultBlockSchema,
  imageBlockSchema,
  usageBlockSchema,
])

/**
 * The one renderable record, shared by live appends, the snapshot and paged
 * history: renderable blocks with thinking and long tool output capped, and the
 * full bodies fetched on demand by `entryId` (#16).
 *
 * Named `TranscriptRecord` rather than the protocol decision's bare `Record`
 * because `Record` is TypeScript's own utility type, which these schemas use.
 */
export const recordSchema = Type.Object(
  {
    entryId: Type.Optional(Type.String()),
    kind: recordKindSchema,
    role: Type.Optional(recordRoleSchema),
    at: Type.Integer(),
    blocks: Type.Array(recordBlockSchema),
    origin: Type.Optional(recordOriginSchema),
    toolName: Type.Optional(Type.String()),
    meta: Type.Optional(Type.Unknown()),
  },
  { additionalProperties: false },
)

type SessionPayload = Record<string, TSchema>

/** A frame as the extension writes it: the socket is the instance, so no ids. */
function sessionEventSchema<const T extends string>(type: T, fields: SessionPayload) {
  return Type.Object(
    { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal(type), ...fields },
    { additionalProperties: false },
  )
}

/** The same frame as the server fans it out: per-instance seq and instance id. */
function sessionFrameSchema<const T extends string>(type: T, fields: SessionPayload) {
  return Type.Object(
    {
      v: Type.Literal(PROTOCOL_VERSION),
      type: Type.Literal(type),
      seq: Type.Integer(),
      instanceId: Type.String(),
      ...fields,
    },
    { additionalProperties: false },
  )
}

const deltaFields: SessionPayload = {
  contentIndex: Type.Integer(),
  text: Type.Optional(Type.String()),
  thinking: Type.Optional(Type.String()),
}

const messageFields: SessionPayload = { record: recordSchema }

const toolFields: SessionPayload = {
  phase: Type.Union([Type.Literal("start"), Type.Literal("update"), Type.Literal("end")]),
  toolCallId: Type.String(),
  name: Type.String(),
  args: Type.Optional(Type.Unknown()),
  text: Type.Optional(Type.String()),
  isError: Type.Optional(Type.Boolean()),
  durationMs: Type.Optional(Type.Integer()),
}

const runFields: SessionPayload = {
  phase: Type.Union([Type.Literal("start"), Type.Literal("end"), Type.Literal("settled")]),
  willRetry: Type.Optional(Type.Boolean()),
  aborted: Type.Optional(Type.Boolean()),
}

const compactionReasonSchema = Type.Union([
  Type.Literal("manual"),
  Type.Literal("threshold"),
  Type.Literal("overflow"),
])

const compactionFields: SessionPayload = {
  phase: Type.Union([Type.Literal("start"), Type.Literal("end")]),
  reason: compactionReasonSchema,
  willRetry: Type.Optional(Type.Boolean()),
  aborted: Type.Optional(Type.Boolean()),
  entryId: Type.Optional(Type.String()),
  summary: Type.Optional(Type.String()),
  firstKeptEntryId: Type.Optional(Type.String()),
  errorMessage: Type.Optional(Type.String()),
}

const queueFields: SessionPayload = {
  steering: Type.Array(Type.String()),
  followUp: Type.Array(Type.String()),
}

const thinkingLevelFields: SessionPayload = { level: Type.String() }

/**
 * Where the session stands: its identity, its current leaf and how many entries
 * it holds. The extension sends it once its socket opens and again after every
 * committed entry, so the server can serve `instance.snapshot` without a
 * round-trip and the browser can tell a tail from the whole conversation.
 */
const headFields: SessionPayload = {
  sessionId: Type.String(),
  leafId: Type.Union([Type.String(), Type.Null()]),
  entryCount: Type.Integer(),
}

/**
 * The entry id of the record the extension just sent, attached by position. pi
 * persists an entry after an extension's `message_end` handler returns, so the
 * id is only observable one macrotask later (#4, measured).
 */
const entryIdFields: SessionPayload = { entryId: Type.String() }

export const sessionHeadEventSchema = sessionEventSchema("session.head", headFields)
export const sessionEntryIdEventSchema = sessionEventSchema("session.entry_id", entryIdFields)
export const sessionMessageDeltaEventSchema = sessionEventSchema("session.message_delta", deltaFields)
export const sessionMessageEventSchema = sessionEventSchema("session.message", messageFields)
export const sessionToolEventSchema = sessionEventSchema("session.tool", toolFields)
export const sessionRunEventSchema = sessionEventSchema("session.run", runFields)
export const sessionCompactionEventSchema = sessionEventSchema("session.compaction", compactionFields)
export const sessionQueueEventSchema = sessionEventSchema("session.queue", queueFields)
export const sessionThinkingLevelEventSchema = sessionEventSchema("session.thinking_level", thinkingLevelFields)

export const sessionHeadSchema = sessionFrameSchema("session.head", headFields)
export const sessionEntryIdSchema = sessionFrameSchema("session.entry_id", entryIdFields)
export const sessionMessageDeltaSchema = sessionFrameSchema("session.message_delta", deltaFields)
export const sessionMessageSchema = sessionFrameSchema("session.message", messageFields)
export const sessionToolSchema = sessionFrameSchema("session.tool", toolFields)
export const sessionRunSchema = sessionFrameSchema("session.run", runFields)
export const sessionCompactionSchema = sessionFrameSchema("session.compaction", compactionFields)
export const sessionQueueSchema = sessionFrameSchema("session.queue", queueFields)
export const sessionThinkingLevelSchema = sessionFrameSchema("session.thinking_level", thinkingLevelFields)

/** Every projected session frame the extension may write, keyed by wire type. */
export const sessionEventSchemas: Record<string, TSchema> = {
  "session.head": sessionHeadEventSchema,
  "session.entry_id": sessionEntryIdEventSchema,
  "session.message_delta": sessionMessageDeltaEventSchema,
  "session.message": sessionMessageEventSchema,
  "session.tool": sessionToolEventSchema,
  "session.run": sessionRunEventSchema,
  "session.compaction": sessionCompactionEventSchema,
  "session.queue": sessionQueueEventSchema,
  "session.thinking_level": sessionThinkingLevelEventSchema,
}

/** The schema for an extension-written session frame, or undefined for other families. */
export function sessionEventSchemaFor(type: string): TSchema | undefined {
  return Object.hasOwn(sessionEventSchemas, type) ? sessionEventSchemas[type] : undefined
}

/**
 * History: what a browser paints before it has asked the machine anything, and
 * what it asks for afterwards.
 *
 * The projection is the one `recordSchema` everywhere — the snapshot, a page and
 * a live append — so the browser has one parser and the big bodies (full
 * thinking, an oversized tool result, image bytes) travel only when a person
 * opens them, through `history.blob.get`.
 */

/** The most records one page carries. */
export const HISTORY_PAGE_LIMIT = 50

/**
 * The most bytes one page carries, unless a single record is larger. A page is
 * bounded to fit one frame; chunking a frame that outgrows the transport is
 * #18's, and it will need only the frames this budget already shapes.
 */
export const HISTORY_PAGE_MAX_BYTES = 262_144

/** The most records an instance's server-side ring keeps for first paint. */
export const HISTORY_RING_MAX_RECORDS = 50

/** The most bytes an instance's server-side ring keeps for first paint. */
export const HISTORY_RING_MAX_BYTES = 262_144

/**
 * The turn pi is streaming right now, as far as the browser can tell. The ring
 * holds committed records only, so #16 never fills this in; the live stream
 * that can is a later ticket.
 */
export const snapshotStreamingSchema = Type.Object(
  {
    text: Type.String(),
    thinking: Type.String(),
    runningTools: Type.Array(Type.String()),
  },
  { additionalProperties: false },
)

/**
 * First paint for one instance, served from the server's ring: the session
 * identity, the current leaf, how many entries the session holds, whether the
 * ring reaches the beginning, and the tail of records. Never blocks on the
 * machine.
 */
export const instanceSnapshotSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("instance.snapshot"),
    seq: Type.Integer(),
    instanceId: Type.String(),
    sessionId: Type.Union([Type.String(), Type.Null()]),
    leafId: Type.Union([Type.String(), Type.Null()]),
    entryCount: Type.Integer(),
    complete: Type.Boolean(),
    oldestEntryId: Type.Optional(Type.String()),
    records: Type.Array(recordSchema),
    streaming: Type.Optional(snapshotStreamingSchema),
  },
  { additionalProperties: false },
)

/** A browser asks for one instance's snapshot; the reply is `instance.snapshot`. */
export const historySubscribeSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("history.subscribe"),
    instanceId: Type.String(),
  },
  { additionalProperties: false },
)

/**
 * One page of the active branch. At most one cursor is set: `beforeEntryId`
 * pages backward (a person scrolling up), `afterEntryId` forward (a browser
 * catching up), neither asks for the tail.
 */
export const historyPageRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("history.page"),
    requestId: Type.String(),
    instanceId: Type.String(),
    beforeEntryId: Type.Optional(Type.String()),
    afterEntryId: Type.Optional(Type.String()),
    limit: Type.Integer({ minimum: 1 }),
    maxBytes: Type.Integer({ minimum: 1 }),
    branch: Type.Literal("active"),
  },
  { additionalProperties: false },
)

const pageReplyFields: SessionPayload = {
  records: Type.Array(recordSchema),
  leafId: Type.Union([Type.String(), Type.Null()]),
  entryCount: Type.Integer(),
  /** There is at least one more record older than the oldest one returned. */
  hasOlder: Type.Boolean(),
  /** The page stopped short of `limit` because the next record would pass `maxBytes`. */
  truncatedByBytes: Type.Boolean(),
}

/** The uncapped body of one record block, fetched by entry id. */
export const historyBlobPartSchema = Type.Union([
  Type.Literal("thinking"),
  Type.Literal("toolResult"),
  Type.Literal("image"),
])

export const historyBlobRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("history.blob.get"),
    requestId: Type.String(),
    instanceId: Type.String(),
    entryId: Type.String(),
    part: historyBlobPartSchema,
  },
  { additionalProperties: false },
)

/** What went wrong with a history request, in the reader's words. */
export const historyErrorCodeSchema = Type.Union([
  /** The id names no position on the active branch, so nothing can be paged from it. */
  Type.Literal("unknown_cursor"),
  /** The server has no live instance to relay the request to. */
  Type.Literal("instance_not_found"),
  /** The entry has no body of the part the caller asked for. */
  Type.Literal("not_found"),
])

/** A reply as the extension writes it: the socket is the instance, so no id. */
function historyReplySchema<const T extends string>(type: T, fields: SessionPayload) {
  return Type.Object(
    { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal(type), requestId: Type.String(), ...fields },
    { additionalProperties: false },
  )
}

/** The same reply on its way to a browser: the server stamps the instance id. */
function historyReplyFrameSchema<const T extends string>(type: T, fields: SessionPayload) {
  return Type.Object(
    {
      v: Type.Literal(PROTOCOL_VERSION),
      type: Type.Literal(type),
      requestId: Type.String(),
      instanceId: Type.String(),
      ...fields,
    },
    { additionalProperties: false },
  )
}

const historyPageReply = historyReplySchema("history.page", pageReplyFields)
const historyPageFrame = historyReplyFrameSchema("history.page", pageReplyFields)

export const historyPageReplySchema = historyPageReply
export const historyPageFrameSchema = historyPageFrame

export const historyPageErrorReplySchema = historyReplySchema("history.page", {
  ok: Type.Literal(false),
  code: historyErrorCodeSchema,
})
export const historyPageErrorFrameSchema = historyReplyFrameSchema("history.page", {
  ok: Type.Literal(false),
  code: historyErrorCodeSchema,
})

const blobReplyFields: SessionPayload = {
  ok: Type.Literal(true),
  entryId: Type.String(),
  part: historyBlobPartSchema,
  /** The full text of a thinking or tool-result body. */
  text: Type.Optional(Type.String()),
  /** The bytes of an image body, base64, with its mime type. */
  data: Type.Optional(Type.String()),
  mimeType: Type.Optional(Type.String()),
}

export const historyBlobReplySchema = historyReplySchema("history.blob.get", blobReplyFields)
export const historyBlobFrameSchema = historyReplyFrameSchema("history.blob.get", blobReplyFields)
export const historyBlobErrorReplySchema = historyReplySchema("history.blob.get", {
  ok: Type.Literal(false),
  code: historyErrorCodeSchema,
})
export const historyBlobErrorFrameSchema = historyReplyFrameSchema("history.blob.get", {
  ok: Type.Literal(false),
  code: historyErrorCodeSchema,
})

/**
 * Composer completion: the bounded lists a machine pushes and the unbounded
 * file walk the browser queries.
 *
 * The lists are per instance and bounded (a few dozen commands, the model
 * catalogue, pi's thinking levels), so they travel as one pushed frame. Files
 * are unbounded and change without an event, so the browser asks per keystroke
 * and the machine answers from `fd` under the instance's working directory.
 */

/** What a slash command is: one of pi's discovered kinds, or a pi built-in. */
export const completionCommandKindSchema = Type.Union([
  Type.Literal("extension"),
  Type.Literal("prompt"),
  Type.Literal("skill"),
  Type.Literal("builtin"),
])

/**
 * One `/` entry. A built-in this PiSwitch cannot execute stays in the list with
 * `available: false` and a description saying why, so the browser refuses it
 * with that reason instead of hard-coding pi's command names.
 */
export const completionCommandSchema = Type.Object(
  {
    name: Type.String(),
    kind: completionCommandKindSchema,
    description: Type.String(),
    argumentHint: Type.Optional(Type.String()),
    available: Type.Boolean(),
  },
  { additionalProperties: false },
)

export const completionModelSchema = Type.Object(
  {
    provider: Type.String(),
    id: Type.String(),
    name: Type.String(),
  },
  { additionalProperties: false },
)

/** One `@` entry: a path under the working directory, relative and display-ready. */
export const completionFileItemSchema = Type.Object(
  {
    path: Type.String(),
    label: Type.String(),
    isDirectory: Type.Boolean(),
  },
  { additionalProperties: false },
)

const completionListFields: SessionPayload = {
  commands: Type.Array(completionCommandSchema),
  models: Type.Array(completionModelSchema),
  thinkingLevels: Type.Array(Type.String()),
  currentModel: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  currentThinkingLevel: Type.Optional(Type.String()),
}

/** The extension writes the lists: the socket is the instance, so no ids. */
export const completionListEventSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("completion.list"), ...completionListFields },
  { additionalProperties: false },
)

/** The server fans the same lists out stamped with the instance and a seq. */
export const completionListSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("completion.list"),
    seq: Type.Integer(),
    instanceId: Type.String(),
    ...completionListFields,
  },
  { additionalProperties: false },
)

/**
 * A browser asks the selected instance for its lists: on subscribe and on an
 * instance switch. The instance answers with one `completion.list` push.
 */
export const completionListRequestSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("completion.list"), instanceId: Type.String() },
  { additionalProperties: false },
)

/** The same ask on the extension hop: the socket is the instance. */
export const completionListRelaySchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("completion.list") },
  { additionalProperties: false },
)

const completionQueryFields: SessionPayload = {
  requestId: Type.String(),
  /** What was typed after `@` (or after `@"`), relative to the working directory. */
  prefix: Type.String(),
}

/** A browser's `@` query: one instance walks its working directory for it. */
export const completionQueryRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("completion.query"),
    instanceId: Type.String(),
    ...completionQueryFields,
  },
  { additionalProperties: false },
)

/** The same query on the extension hop: the socket is the instance. */
export const completionQueryRelaySchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("completion.query"), ...completionQueryFields },
  { additionalProperties: false },
)

const completionResultsFields: SessionPayload = {
  requestId: Type.String(),
  items: Type.Array(completionFileItemSchema),
  /** The walk had more matches than it returned. */
  truncated: Type.Boolean(),
}

/** The extension answers a query: the server stamps the instance on the way back. */
export const completionResultsEventSchema = Type.Object(
  { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal("completion.results"), ...completionResultsFields },
  { additionalProperties: false },
)

export const completionResultsSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("completion.results"),
    instanceId: Type.String(),
    ...completionResultsFields,
  },
  { additionalProperties: false },
)

export type Cwd = Static<typeof cwdSchema>
export type Machine = Static<typeof machineSchema>
export type InstanceState = Static<typeof instanceStateSchema>
export type InstanceView = Static<typeof instanceViewSchema>
export type TreeCwd = Static<typeof treeCwdSchema>
export type TreeMachine = Static<typeof treeMachineSchema>
export type TreeSnapshot = Static<typeof treeSnapshotSchema>
export type InstanceJoined = Static<typeof instanceJoinedSchema>
export type InstanceUpdated = Static<typeof instanceUpdatedSchema>
export type InstanceStale = Static<typeof instanceStaleSchema>
export type InstanceLeft = Static<typeof instanceLeftSchema>
export type ProtocolRange = Static<typeof protocolRangeSchema>
export type HelloWeb = Static<typeof helloWebSchema>
export type HelloExtension = Static<typeof helloExtensionSchema>
export type HelloRejected = Static<typeof helloRejectedSchema>
export type Heartbeat = Static<typeof heartbeatSchema>
export type InstanceUpdateRequest = Static<typeof instanceUpdateRequestSchema>
export type PresenceUpdated = Static<typeof presenceEventSchema>
export type RecordKind = Static<typeof recordKindSchema>
export type RecordRole = Static<typeof recordRoleSchema>
export type RecordOrigin = Static<typeof recordOriginSchema>
export type RecordBlock = Static<typeof recordBlockSchema>
export type TranscriptRecord = Static<typeof recordSchema>

export type SessionMessageDelta = Static<typeof sessionMessageDeltaSchema>
export type SessionMessage = Static<typeof sessionMessageSchema>
export type SessionTool = Static<typeof sessionToolSchema>
export type SessionRun = Static<typeof sessionRunSchema>
export type SessionCompaction = Static<typeof sessionCompactionSchema>
export type SessionQueue = Static<typeof sessionQueueSchema>
export type SessionThinkingLevel = Static<typeof sessionThinkingLevelSchema>
export type SessionHead = Static<typeof sessionHeadSchema>
export type SessionEntryId = Static<typeof sessionEntryIdSchema>

export type InstanceSnapshot = Static<typeof instanceSnapshotSchema>
export type SnapshotStreaming = Static<typeof snapshotStreamingSchema>
export type HistorySubscribe = Static<typeof historySubscribeSchema>
export type HistoryPageRequest = Static<typeof historyPageRequestSchema>
export type HistoryPageFrame = Static<typeof historyPageFrameSchema>
export type HistoryPageReply = Static<typeof historyPageReplySchema>
export type HistoryPageErrorFrame = Static<typeof historyPageErrorFrameSchema>
export type HistoryPageErrorReply = Static<typeof historyPageErrorReplySchema>
export type HistoryBlobPart = Static<typeof historyBlobPartSchema>
export type HistoryBlobRequest = Static<typeof historyBlobRequestSchema>
export type HistoryBlobFrame = Static<typeof historyBlobFrameSchema>
export type HistoryBlobReply = Static<typeof historyBlobReplySchema>
export type HistoryBlobErrorFrame = Static<typeof historyBlobErrorFrameSchema>
export type HistoryBlobErrorReply = Static<typeof historyBlobErrorReplySchema>
export type HistoryErrorCode = Static<typeof historyErrorCodeSchema>

/** A history request a browser sends and the server relays to the machine. */
export type HistoryRequest = HistoryPageRequest | HistoryBlobRequest

/** The answer the extension writes back; the server stamps the instance id. */
export type HistoryReply =
  | HistoryPageReply
  | HistoryPageErrorReply
  | HistoryBlobReply
  | HistoryBlobErrorReply

export type SessionAction = Static<typeof sessionActionSchema>
export type SessionSummary = Static<typeof sessionSummarySchema>
export type SessionTreeEntry = Static<typeof sessionTreeEntrySchema>
export type CmdSessionRequest = Static<typeof cmdSessionRequestSchema>
export type CmdSession = Static<typeof cmdSessionSchema>
export type ResSessionEvent = Static<typeof resSessionEventSchema>
export type ResSession = Static<typeof resSessionSchema>
export type CmdSessionListRequest = Static<typeof cmdSessionListRequestSchema>
export type CmdSessionList = Static<typeof cmdSessionListSchema>
export type ResSessionListEvent = Static<typeof resSessionListEventSchema>
export type ResSessionList = Static<typeof resSessionListSchema>
export type CmdSessionTreeRequest = Static<typeof cmdSessionTreeRequestSchema>
export type CmdSessionTree = Static<typeof cmdSessionTreeSchema>
export type ResSessionTreeEvent = Static<typeof resSessionTreeEventSchema>
export type ResSessionTree = Static<typeof resSessionTreeSchema>
export type CmdConfig = Static<typeof cmdConfigSchema>
export type CmdConfigRequest = Static<typeof cmdConfigRequestSchema>
export type ResConfig = Static<typeof resConfigSchema>
export type ResConfigEvent = Static<typeof resConfigEventSchema>
export type CmdInfo = Static<typeof cmdInfoSchema>
export type CmdInfoRequest = Static<typeof cmdInfoRequestSchema>
export type ResInfo = Static<typeof resInfoSchema>
export type ResInfoEvent = Static<typeof resInfoEventSchema>

export type CompletionCommandKind = Static<typeof completionCommandKindSchema>
export type CompletionCommand = Static<typeof completionCommandSchema>
export type CompletionModel = Static<typeof completionModelSchema>
export type CompletionFileItem = Static<typeof completionFileItemSchema>
export type CompletionListEvent = Static<typeof completionListEventSchema>
export type CompletionList = Static<typeof completionListSchema>
export type CompletionListRequest = Static<typeof completionListRequestSchema>
export type CompletionListRelay = Static<typeof completionListRelaySchema>
export type CompletionQueryRequest = Static<typeof completionQueryRequestSchema>
export type CompletionQueryRelay = Static<typeof completionQueryRelaySchema>
export type CompletionResultsEvent = Static<typeof completionResultsEventSchema>
export type CompletionResults = Static<typeof completionResultsSchema>

/** What a browser asks a machine to do by relayed request. */
export type CompletionRequest = CompletionListRelay | CompletionQueryRelay

/** Every request the server relays onto an extension socket. */
export type RelayedRequest = HistoryRequest | CompletionRequest

export type PromptDisposition = Static<typeof promptDispositionSchema>
export type StreamingBehavior = Static<typeof streamingBehaviorSchema>
export type PromptAttachment = Static<typeof promptAttachmentSchema>
export type CmdPromptRequest = Static<typeof cmdPromptRequestSchema>
export type CmdPrompt = Static<typeof cmdPromptSchema>
export type CmdAbortRequest = Static<typeof cmdAbortRequestSchema>
export type CmdAbort = Static<typeof cmdAbortSchema>
export type ResPromptEvent = Static<typeof resPromptEventSchema>
export type ResAbortEvent = Static<typeof resAbortEventSchema>
export type ResErrorEvent = Static<typeof resErrorEventSchema>
export type ResPrompt = Static<typeof resPromptSchema>
export type ResAbort = Static<typeof resAbortSchema>
export type ResError = Static<typeof resErrorSchema>
export type OriginMarker = Static<typeof originMarkerSchema>

/** A command relayed from the browser hop to an extension socket. */
export type CommandFrame = CmdPrompt | CmdAbort | CmdSession | CmdSessionList | CmdSessionTree | CmdConfig | CmdInfo

/** A response relayed from an extension socket back to the browser that asked. */
export type ResponseFrame = ResPrompt | ResAbort | ResError | ResSession | ResSessionList | ResSessionTree | ResConfig | ResInfo

/** A command a browser writes and the server relays: the browser hop carries the instance. */
export type CommandRequest = CmdPromptRequest | CmdAbortRequest | CmdSessionRequest | CmdSessionListRequest | CmdSessionTreeRequest | CmdConfigRequest | CmdInfoRequest

/**
 * The plugin family: `<capability>.<phase>` frames the server relays without
 * inspecting. A plugin's records live in `payload`, which this package carries
 * as opaque JSON; only the capability that owns them reads it.
 */
export const PLUGIN_FAMILY_PREFIX = "plugin."

/** Every plugin frame type, whatever its capability. */
export function isPluginFrame(type: string): boolean {
  return type.startsWith(PLUGIN_FAMILY_PREFIX)
}

/**
 * The interaction envelope: the one capability v1 ships. The plugin names what
 * it is asking (`kind` + `version`), owns the payload and the first-answer-wins
 * gate; the extension, the server and the web only carry these records.
 *
 * `kind` is `"<plugin-package>:<interaction-name>"` and `version` names the
 * payload shape; the web matches a renderer on the exact pair.
 */
export const interactionRequestRecordSchema = Type.Object(
  {
    interactionId: Type.String(),
    kind: Type.String(),
    version: Type.Integer({ minimum: 1 }),
    payload: Type.Unknown(),
  },
  { additionalProperties: false },
)

/** One browser attempt: the answer the renderer produced, relayed untouched. */
export const interactionAnswerRecordSchema = Type.Object(
  {
    interactionId: Type.String(),
    requestId: Type.String(),
    /** The renderer's answer; absent when the human canceled. */
    answer: Type.Optional(Type.Unknown()),
    /** The human dismissed the card, so no answer exists to accept. */
    cancel: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)

/**
 * The plugin's verdict on one attempt. `ok: false` keeps the card open with the
 * reason shown and settles nothing; `requestId` names the attempt it answers.
 */
export const interactionResultRecordSchema = Type.Object(
  {
    interactionId: Type.String(),
    requestId: Type.Optional(Type.String()),
    ok: Type.Boolean(),
    code: Type.Optional(Type.String()),
    reason: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
)

/** Why an interaction ended. `timeout` is the plugin's own deadline, never the SDK's. */
export const interactionResolutionSchema = Type.Union([
  Type.Literal("answered"),
  Type.Literal("canceled"),
  Type.Literal("timeout"),
  Type.Literal("aborted"),
])

/** Which window settled it: the terminal (`local`) or the web (`remote`). */
export const interactionSourceSchema = Type.Union([Type.Literal("local"), Type.Literal("remote")])

/** The authoritative close: exactly one per interaction, and the only one the web obeys. */
export const interactionClosedRecordSchema = Type.Object(
  {
    interactionId: Type.String(),
    resolution: interactionResolutionSchema,
    source: Type.Optional(interactionSourceSchema),
  },
  { additionalProperties: false },
)

/**
 * The one place anything outside a capability reads inside its payload: the id
 * naming which interaction a record is about. The server needs it to hold an
 * instance's open set, to diff that set after a reattach and to answer
 * `hasPendingInteraction`; every other field stays opaque, and the frame is
 * still relayed without being rewritten.
 */
export function interactionIdOf(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined
  const value = (payload as { interactionId?: unknown }).interactionId
  return typeof value === "string" ? value : undefined
}

const interactionRequestPayload = interactionRequestRecordSchema
const interactionAnswerPayload = interactionAnswerRecordSchema
const interactionResultPayload = interactionResultRecordSchema
const interactionClosedPayload = interactionClosedRecordSchema

/** An extension-written plugin frame: the socket is the instance, so no ids. */
function pluginEventSchema<const T extends string>(type: T, payload: TSchema) {
  return Type.Object(
    { v: Type.Literal(PROTOCOL_VERSION), type: Type.Literal(type), payload },
    { additionalProperties: false },
  )
}

/** The same frame as the server fans it out, stamped with the instance and a seq. */
function pluginFrameSchema<const T extends string>(type: T, payload: TSchema) {
  return Type.Object(
    {
      v: Type.Literal(PROTOCOL_VERSION),
      type: Type.Literal(type),
      seq: Type.Integer(),
      instanceId: Type.String(),
      payload,
    },
    { additionalProperties: false },
  )
}

export const pluginInteractionRequestEventSchema = pluginEventSchema(
  "plugin.interaction.request",
  interactionRequestPayload,
)
export const pluginInteractionResultEventSchema = pluginEventSchema(
  "plugin.interaction.result",
  interactionResultPayload,
)
export const pluginInteractionClosedEventSchema = pluginEventSchema(
  "plugin.interaction.closed",
  interactionClosedPayload,
)

export const pluginInteractionRequestFrameSchema = pluginFrameSchema(
  "plugin.interaction.request",
  interactionRequestPayload,
)
export const pluginInteractionResultFrameSchema = pluginFrameSchema(
  "plugin.interaction.result",
  interactionResultPayload,
)
export const pluginInteractionClosedFrameSchema = pluginFrameSchema(
  "plugin.interaction.closed",
  interactionClosedPayload,
)

/** The open set itself, as the server hands it to browsers after a reattach. */
const interactionPendingPayload = Type.Object(
  { requests: Type.Array(interactionRequestPayload) },
  { additionalProperties: false },
)

/**
 * The corrected open set for one instance, server -> web: every interaction the
 * machine still holds, after a reattach or a drawn-out answer. A browser replaces
 * its cards with it, so a question opened while the socket was down appears and
 * one answered elsewhere meanwhile disappears. The extension never writes this
 * frame; only the server, which has just diffed `plugin.listPending`, does.
 */
export const pluginInteractionPendingFrameSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("plugin.interaction.pending"),
    seq: Type.Integer(),
    instanceId: Type.String(),
    payload: interactionPendingPayload,
  },
  { additionalProperties: false },
)

/** A browser's answer: the web hop names the instance, the extension hop does not. */
export const pluginInteractionAnswerRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("plugin.interaction.answer"),
    instanceId: Type.String(),
    payload: interactionAnswerPayload,
  },
  { additionalProperties: false },
)

export const pluginInteractionAnswerSchema = pluginEventSchema(
  "plugin.interaction.answer",
  interactionAnswerPayload,
)

/** Every plugin event an extension may write, keyed by wire type. */
export const pluginEventSchemas: Record<string, TSchema> = {
  "plugin.interaction.request": pluginInteractionRequestEventSchema,
  "plugin.interaction.result": pluginInteractionResultEventSchema,
  "plugin.interaction.closed": pluginInteractionClosedEventSchema,
}

/**
 * The schema for an extension-written plugin event, or undefined for anything
 * else. The server deliberately does not use this: it relays plugin frames
 * without inspecting them, so a new capability needs no server code.
 */
export function pluginEventSchemaFor(type: string): TSchema | undefined {
  return Object.hasOwn(pluginEventSchemas, type) ? pluginEventSchemas[type] : undefined
}

/**
 * The open-request query: a browser (or the server after a reattach) asks the
 * extension for the interactions it still holds, and the extension answers from
 * the cache it keeps of requests it has seen.
 */
export const PLUGIN_LIST_PENDING_TYPE = "plugin.listPending"

export const pluginListPendingRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal(PLUGIN_LIST_PENDING_TYPE),
    instanceId: Type.String(),
    requestId: Type.String(),
  },
  { additionalProperties: false },
)

const listPendingReplyFields: SessionPayload = { requestId: Type.String() }

/** A reply as the extension writes it: the socket is the instance, so no id. */
export const pluginListPendingReplySchema = Type.Union([
  Type.Object(
    {
      v: Type.Literal(PROTOCOL_VERSION),
      type: Type.Literal(PLUGIN_LIST_PENDING_TYPE),
      ...listPendingReplyFields,
      ok: Type.Literal(true),
      requests: Type.Array(interactionRequestPayload),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      v: Type.Literal(PROTOCOL_VERSION),
      type: Type.Literal(PLUGIN_LIST_PENDING_TYPE),
      ...listPendingReplyFields,
      ok: Type.Literal(false),
      code: Type.String(),
    },
    { additionalProperties: false },
  ),
])

/** The same request on the extension hop: the socket is the instance, so no id. */
export const pluginListPendingRelaySchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal(PLUGIN_LIST_PENDING_TYPE),
    requestId: Type.String(),
  },
  { additionalProperties: false },
)

/** The same reply on its way to the browser that asked. */
export const pluginListPendingFrameSchema = Type.Union([
  Type.Object(
    {
      v: Type.Literal(PROTOCOL_VERSION),
      type: Type.Literal(PLUGIN_LIST_PENDING_TYPE),
      instanceId: Type.String(),
      ...listPendingReplyFields,
      ok: Type.Literal(true),
      requests: Type.Array(interactionRequestPayload),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      v: Type.Literal(PROTOCOL_VERSION),
      type: Type.Literal(PLUGIN_LIST_PENDING_TYPE),
      instanceId: Type.String(),
      ...listPendingReplyFields,
      ok: Type.Literal(false),
      code: Type.String(),
    },
    { additionalProperties: false },
  ),
])

export type InteractionRequestRecord = Static<typeof interactionRequestRecordSchema>
export type InteractionAnswerRecord = Static<typeof interactionAnswerRecordSchema>
export type InteractionResultRecord = Static<typeof interactionResultRecordSchema>
export type InteractionClosedRecord = Static<typeof interactionClosedRecordSchema>
export type InteractionResolution = Static<typeof interactionResolutionSchema>
export type InteractionSource = Static<typeof interactionSourceSchema>

export type PluginInteractionRequestFrame = Static<typeof pluginInteractionRequestFrameSchema>
export type PluginInteractionResultFrame = Static<typeof pluginInteractionResultFrameSchema>
export type PluginInteractionClosedFrame = Static<typeof pluginInteractionClosedFrameSchema>
export type PluginInteractionPendingFrame = Static<typeof pluginInteractionPendingFrameSchema>

export type PluginInteractionRequestEvent = Static<typeof pluginInteractionRequestEventSchema>
export type PluginInteractionResultEvent = Static<typeof pluginInteractionResultEventSchema>
export type PluginInteractionClosedEvent = Static<typeof pluginInteractionClosedEventSchema>
export type PluginInteractionAnswerEvent = Static<typeof pluginInteractionAnswerSchema>
export type PluginInteractionAnswerRequest = Static<typeof pluginInteractionAnswerRequestSchema>
export type PluginListPendingRequest = Static<typeof pluginListPendingRequestSchema>
export type PluginListPendingReply = Static<typeof pluginListPendingReplySchema>
export type PluginListPendingFrame = Static<typeof pluginListPendingFrameSchema>
export type PluginListPendingRelay = Static<typeof pluginListPendingRelaySchema>

/** Any plugin frame an extension writes: a capability's phase, with its payload. */
export interface PluginEvent {
  v: typeof PROTOCOL_VERSION
  type: string
  payload: unknown
}

/** The same frame as the server fans it out. */
export interface PluginFrame extends PluginEvent {
  seq: number
  instanceId: string
}

/** What a browser's plugin frame becomes on the extension hop: the socket is the instance. */
export type PluginRelay = PluginEvent | PluginListPendingRelay

/** Every projected session frame, as the server fans it out to web clients. */
export type SessionFrame =
  | SessionHead
  | SessionEntryId
  | SessionMessageDelta
  | SessionMessage
  | SessionTool
  | SessionRun
  | SessionCompaction
  | SessionQueue
  | SessionThinkingLevel

/** The same frames before the server stamps the socket's instance id and a seq. */
export type SessionEvent = Omit<SessionFrame, "seq" | "instanceId">

export type ServerFrame =
  | TreeSnapshot
  | InstanceJoined
  | InstanceUpdated
  | InstanceStale
  | InstanceLeft
  | InstanceSnapshot
  | HelloRejected
  | PresenceUpdated
  | SessionFrame
  | ResponseFrame
  | HistoryPageFrame
  | HistoryPageErrorFrame
  | HistoryBlobFrame
  | HistoryBlobErrorFrame
  | PluginFrameUnion
  | PluginListPendingFrame
  | CompletionList
  | CompletionResults

/** Every plugin event a browser may write. */
export type PluginClientFrame = PluginInteractionAnswerRequest | PluginListPendingRequest

/** Every plugin event an extension may write. */
export type PluginExtensionFrame =
  | PluginInteractionRequestEvent
  | PluginInteractionResultEvent
  | PluginInteractionClosedEvent
  | PluginInteractionAnswerEvent
  | PluginListPendingReply

/** The same frames as the server fans them out to browsers. */
export type PluginFrameUnion =
  | PluginInteractionRequestFrame
  | PluginInteractionResultFrame
  | PluginInteractionClosedFrame
  | PluginInteractionPendingFrame

export type ClientFrame =
  | HelloWeb
  | HelloExtension
  | Heartbeat
  | InstanceUpdateRequest
  | CommandRequest
  | HistorySubscribe
  | HistoryPageRequest
  | HistoryBlobRequest
  | PluginClientFrame
  | CompletionListRequest
  | CompletionQueryRequest

/**
 * Every frame an extension may write. Session events and plugin events only;
 * command responses, history replies and listPending replies are relayed.
 */
export type ExtensionFrame =
  | ClientFrame
  | SessionEvent
  | HistoryReply
  | ResPromptEvent
  | ResAbortEvent
  | ResErrorEvent
  | PluginExtensionFrame
  | ResSessionEvent
  | ResSessionListEvent
  | ResSessionTreeEvent
  | ResConfigEvent
  | ResInfoEvent
  | CompletionListEvent
  | CompletionResultsEvent

/** The fields every wire frame shares. Unknown fields are allowed when reading. */
export interface Envelope {
  v: number
  type: string
  seq?: number
  instanceId?: string
  requestId?: string
  [field: string]: unknown
}

export type FrameRead =
  | { ok: true; frame: Envelope }
  | { ok: false; code: "invalid_json" | "invalid_envelope" }

const relaxedSchemas = new WeakMap<TSchema, TSchema>()

/**
 * Readers ignore fields they do not know (protocol v1). Writers are strict:
 * their schemas keep `additionalProperties: false`. Relaxing a schema for a
 * read is therefore a recursive, cached copy that only widens objects.
 */
function relaxedForRead(schema: TSchema): TSchema {
  const cached = relaxedSchemas.get(schema)
  if (cached) return cached

  const source = schema as Record<string, unknown>
  let relaxed: TSchema
  if (source.type === "object") {
    const properties = (source.properties ?? {}) as Record<string, TSchema>
    relaxed = {
      ...source,
      additionalProperties: true,
      properties: Object.fromEntries(
        Object.entries(properties).map(([key, value]) => [key, relaxedForRead(value)]),
      ),
    } as TSchema
  } else if (source.type === "array" && source.items) {
    relaxed = { ...source, items: relaxedForRead(source.items as TSchema) } as TSchema
  } else if (Array.isArray(source.anyOf)) {
    relaxed = { ...source, anyOf: source.anyOf.map((item) => relaxedForRead(item as TSchema)) } as TSchema
  } else if (Array.isArray(source.oneOf)) {
    relaxed = { ...source, oneOf: source.oneOf.map((item) => relaxedForRead(item as TSchema)) } as TSchema
  } else {
    relaxed = schema
  }

  relaxedSchemas.set(schema, relaxed)
  return relaxed
}

/** Validate a frame while ignoring unknown fields, as a reader must. */
export function checkRead<T extends TSchema>(schema: T, value: unknown): value is Static<T> {
  return Value.Check(relaxedForRead(schema), value)
}

/** Validate a frame exactly, as a writer's own schema test does. */
export function checkWrite<T extends TSchema>(schema: T, value: unknown): value is Static<T> {
  return Value.Check(schema, value)
}

export function encodeFrame(frame: ServerFrame | ExtensionFrame | CommandFrame): string {
  return JSON.stringify(frame)
}

function decode(raw: string | Uint8Array): unknown {
  const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw)
  return JSON.parse(text)
}

/**
 * Decode the shared envelope. It deliberately does not reject an unknown
 * `type`: readers ignore frames they do not understand.
 */
export function readFrame(raw: string | Uint8Array): FrameRead {
  let value: unknown
  try {
    value = decode(raw)
  } catch {
    return { ok: false, code: "invalid_json" }
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, code: "invalid_envelope" }
  }

  const frame = value as Record<string, unknown>
  if (typeof frame.v !== "number" || typeof frame.type !== "string") {
    return { ok: false, code: "invalid_envelope" }
  }

  return { ok: true, frame: frame as Envelope }
}

/**
 * Transport hardening: a serialised frame above this many bytes is split into
 * `chunk.start` / `chunk.part` frames before it crosses either hop, and put back
 * together before the reader parses it. The threshold is a property of the
 * transport, not of a family, so a history page, a snapshot and an opaque
 * plugin payload are treated alike.
 */
export const CHUNK_FRAME_THRESHOLD_BYTES = 262_144

/** The most UTF-8 bytes one `chunk.part.data` string carries. */
export const CHUNK_PART_MAX_BYTES = 65_536

export const chunkStartSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("chunk.start"),
    chunkId: Type.String(),
    total: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
)

export const chunkPartSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("chunk.part"),
    chunkId: Type.String(),
    index: Type.Integer({ minimum: 0 }),
    data: Type.String(),
  },
  { additionalProperties: false },
)

export type ChunkStart = Static<typeof chunkStartSchema>
export type ChunkPart = Static<typeof chunkPartSchema>
export type ChunkFrame = ChunkStart | ChunkPart

export function isChunkFrame(frame: Envelope): boolean {
  return frame.type === "chunk.start" || frame.type === "chunk.part"
}

function utf8Length(char: string): number {
  const code = char.codePointAt(0) ?? 0
  if (code < 0x80) return 1
  if (code < 0x800) return 2
  if (code < 0x10000) return 3
  return 4
}

/** Split text on code-point boundaries so no part exceeds `maxBytes` of UTF-8. */
function splitTextByBytes(text: string, maxBytes: number): string[] {
  const parts: string[] = []
  let current = ""
  let currentBytes = 0

  for (const char of text) {
    const size = utf8Length(char)
    if (currentBytes + size > maxBytes) {
      parts.push(current)
      current = ""
      currentBytes = 0
    }
    current += char
    currentBytes += size
  }
  if (current.length > 0) parts.push(current)
  return parts
}

/**
 * Challenge one serialised frame: return just that frame when it fits in one
 * message, otherwise its `chunk.start` and parts. The same function runs on
 * both hops, so either end can read what the other wrote.
 */
export function chunkEncodedFrame(encoded: string, chunkId: string = crypto.randomUUID()): string[] {
  if (new TextEncoder().encode(encoded).length <= CHUNK_FRAME_THRESHOLD_BYTES) return [encoded]

  const parts = splitTextByBytes(encoded, CHUNK_PART_MAX_BYTES)
  const frames: ChunkFrame[] = [
    { v: PROTOCOL_VERSION, type: "chunk.start", chunkId, total: parts.length },
    ...parts.map((data, index) => ({
      v: PROTOCOL_VERSION,
      type: "chunk.part" as const,
      chunkId,
      index,
      data,
    })),
  ]
  return frames.map((frame) => JSON.stringify(frame))
}

/** The wire frames for one logically-serialised frame. */
export function encodeChunked(frame: unknown): string[] {
  return chunkEncodedFrame(JSON.stringify(frame))
}

interface PendingChunk {
  total: number
  parts: Map<number, string>
}

/**
 * Puts `chunk.*` frames back together before the reader parses them. Non-chunk
 * frames pass straight through, so callers use one path for every message.
 */
export class ChunkAssembler {
  readonly #pending = new Map<string, PendingChunk>()

  /** Null means a chunk is still missing; otherwise this is the completed frame. */
  accept(frame: Envelope): FrameRead | null {
    if (!isChunkFrame(frame)) return { ok: true, frame }

    if (frame.type === "chunk.start") {
      if (!checkRead(chunkStartSchema, frame)) return { ok: false, code: "invalid_envelope" }
      const start = frame as ChunkStart
      this.#pending.set(start.chunkId, { total: start.total, parts: new Map() })
      return null
    }

    if (!checkRead(chunkPartSchema, frame)) return { ok: false, code: "invalid_envelope" }
    const part = frame as ChunkPart
    const pending = this.#pending.get(part.chunkId)
    if (!pending || part.index >= pending.total) return { ok: false, code: "invalid_envelope" }

    pending.parts.set(part.index, part.data)
    if (pending.parts.size < pending.total) return null

    this.#pending.delete(part.chunkId)
    const encoded = Array.from({ length: pending.total }, (_, index) => pending.parts.get(index)).join("")
    return readFrame(encoded)
  }

  /** Drop partial messages, for instance when the peer that was writing them closes. */
  clear(): void {
    this.#pending.clear()
  }
}

/** Read one incoming message, reassembling chunks first. Null while one is incomplete. */
export function readIncoming(raw: string | Uint8Array, assembler: ChunkAssembler): FrameRead | null {
  const read = readFrame(raw)
  if (!read.ok) return read
  return assembler.accept(read.frame)
}

/** A protocol range is compatible when it contains this package's v1. */
export function protocolSupportsVersion(range: ProtocolRange): boolean {
  return range.min <= PROTOCOL_VERSION && range.max >= PROTOCOL_VERSION
}

export function isHello(frame: Envelope): boolean {
  return frame.type === "hello"
}
