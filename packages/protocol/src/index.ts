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

export const instanceUpdatedSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("instance.updated"),
    seq: Type.Integer(),
    instance: instanceViewSchema,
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
 * The extension-side rename announcement. The server fans the same type out to
 * web clients with an `instance` object instead of a bare `name`.
 */
export const instanceUpdateRequestSchema = Type.Object(
  {
    v: Type.Literal(PROTOCOL_VERSION),
    type: Type.Literal("instance.updated"),
    name: Type.String(),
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

export const sessionMessageDeltaEventSchema = sessionEventSchema("session.message_delta", deltaFields)
export const sessionMessageEventSchema = sessionEventSchema("session.message", messageFields)
export const sessionToolEventSchema = sessionEventSchema("session.tool", toolFields)
export const sessionRunEventSchema = sessionEventSchema("session.run", runFields)
export const sessionCompactionEventSchema = sessionEventSchema("session.compaction", compactionFields)
export const sessionQueueEventSchema = sessionEventSchema("session.queue", queueFields)
export const sessionThinkingLevelEventSchema = sessionEventSchema("session.thinking_level", thinkingLevelFields)

export const sessionMessageDeltaSchema = sessionFrameSchema("session.message_delta", deltaFields)
export const sessionMessageSchema = sessionFrameSchema("session.message", messageFields)
export const sessionToolSchema = sessionFrameSchema("session.tool", toolFields)
export const sessionRunSchema = sessionFrameSchema("session.run", runFields)
export const sessionCompactionSchema = sessionFrameSchema("session.compaction", compactionFields)
export const sessionQueueSchema = sessionFrameSchema("session.queue", queueFields)
export const sessionThinkingLevelSchema = sessionFrameSchema("session.thinking_level", thinkingLevelFields)

/** Every projected session frame the extension may write, keyed by wire type. */
export const sessionEventSchemas: Record<string, TSchema> = {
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

/** Every projected session frame, as the server fans it out to web clients. */
export type SessionFrame =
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
  | HelloRejected
  | SessionFrame

export type ClientFrame = HelloWeb | HelloExtension | Heartbeat | InstanceUpdateRequest

/** Every frame the extension may write; session events are projected, not forwarded. */
export type ExtensionFrame = ClientFrame | SessionEvent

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

export function encodeFrame(frame: ServerFrame | ExtensionFrame): string {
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

/** A protocol range is compatible when it contains this package's v1. */
export function protocolSupportsVersion(range: ProtocolRange): boolean {
  return range.min <= PROTOCOL_VERSION && range.max >= PROTOCOL_VERSION
}

export function isHello(frame: Envelope): boolean {
  return frame.type === "hello"
}
