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

export type ServerFrame =
  | TreeSnapshot
  | InstanceJoined
  | InstanceUpdated
  | InstanceStale
  | InstanceLeft
  | HelloRejected

export type ClientFrame = HelloWeb | HelloExtension | Heartbeat | InstanceUpdateRequest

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

export function encodeFrame(frame: ServerFrame | ClientFrame): string {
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
