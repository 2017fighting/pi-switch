import {
  PROTOCOL_VERSION,
  checkRead,
  historyBlobRequestSchema,
  historyPageRequestSchema,
  type Envelope,
  type HistoryBlobPart,
  type HistoryBlobRequest,
  type HistoryPageReply,
  type HistoryPageRequest,
  type HistoryReply,
  type RecordOrigin,
  type SessionEvent,
  type TranscriptRecord,
} from "@piswitch/protocol"
import {
  projectEntry,
  projectOrigins,
  toolResultText,
  type MessageBlock,
  type MessageLike,
  type SessionEntryLike,
} from "./project"

export type { SessionEntryLike }

/**
 * The read-only slice of pi's `ctx.sessionManager` that history needs. pi's own
 * `SessionManager` satisfies it; tests drive it from a scripted session.
 */
export interface SessionReader {
  getSessionId(): string
  getLeafId(): string | null
  getEntryCount(): number
  /** The active branch, root first — never a slice of `getEntries()`. */
  getBranch(): SessionEntryLike[]
  getEntry(id: string): SessionEntryLike | undefined
}

export interface HistoryBridgeOptions {
  read(): SessionReader | undefined
  send(frame: HistoryReply): void
}

/** Where the session stands, for the server's first paint. */
export function headEvent(session: SessionReader): SessionEvent {
  return {
    v: PROTOCOL_VERSION,
    type: "session.head",
    sessionId: session.getSessionId(),
    leafId: session.getLeafId(),
    entryCount: session.getEntryCount(),
  }
}

/**
 * The id of the entry pi persisted for the record just sent, or undefined when
 * it cannot be proven.
 *
 * pi persists a message only after an extension's `message_end` handler has
 * returned, so the id is one macrotask late (#4, measured). Reading the leaf is
 * not enough: the new leaf must hang off the leaf the handler saw, or a parallel
 * tool call (or a `/tree` move) got there first and the record stays positional
 * until `history.page` resolves it.
 */
export function committedEntryId(
  session: SessionReader,
  previousLeafId: string | null,
): string | undefined {
  const leafId = session.getLeafId()
  if (!leafId || leafId === previousLeafId) return undefined
  const entry = session.getEntry(leafId)
  return entry && entry.parentId === previousLeafId ? leafId : undefined
}

interface PagePick {
  records: TranscriptRecord[]
  hasOlder: boolean
  truncatedByBytes: boolean
}

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length
}

/**
 * Pick one page of the active branch, oldest record first in either direction,
 * so a page is prepended or appended without reversing it.
 *
 * Undefined means the cursor names no position on this branch: a session that
 * never had that entry, or one that has moved to another branch. The caller
 * answers `unknown_cursor` rather than pretending the caller asked for the
 * newest page.
 */
function pickPage(
  branch: SessionEntryLike[],
  request: HistoryPageRequest,
  origins: ReadonlyMap<string, RecordOrigin>,
): PagePick | undefined {
  const cursor = request.beforeEntryId ?? request.afterEntryId
  const backward = request.beforeEntryId !== undefined || request.afterEntryId === undefined
  const start = cursor === undefined ? branch.length : branch.findIndex((entry) => entry.id === cursor)
  if (start < 0) return undefined

  const order: number[] = []
  if (backward) for (let index = start - 1; index >= 0; index -= 1) order.push(index)
  else for (let index = start + 1; index < branch.length; index += 1) order.push(index)

  const records: TranscriptRecord[] = []
  let bytes = 0
  let truncatedByBytes = false
  for (const index of order) {
    if (records.length >= request.limit) break

    const record = projectEntry(branch[index], origins)
    if (!record) continue

    const size = utf8Length(JSON.stringify(record))
    // A single record larger than the budget still travels alone: the projection
    // caps the bodies that would make a page enormous, and #18 chunks a frame
    // that outgrows the transport.
    if (records.length > 0 && bytes + size > request.maxBytes) {
      truncatedByBytes = true
      break
    }

    records.push(record)
    bytes += size
  }

  if (backward) records.reverse()
  const oldest = records.length > 0 ? branch.findIndex((entry) => entry.id === records[0].entryId) : -1

  return {
    records,
    hasOlder: oldest > 0 && branch.slice(0, oldest).some((entry) => projectEntry(entry, origins) !== undefined),
    truncatedByBytes,
  }
}

/**
 * The body of one record block, uncapped: what the projection cut to
 * `RECORD_TEXT_CAP` is still in pi's session, and image bytes are only here.
 * An entry with several images yields the first; the record names the entry,
 * not the image.
 */
function bodyOf(
  entry: SessionEntryLike,
  part: HistoryBlobPart,
): { text: string } | { data: string; mimeType: string } | undefined {
  if (entry.type !== "message" || !entry.message) return undefined
  const message: MessageLike = entry.message
  const content = Array.isArray(message.content) ? (message.content as readonly MessageBlock[]) : undefined

  if (part === "thinking") {
    const thinking = (content ?? []).flatMap((block) => (block.type === "thinking" ? [block.thinking] : []))
    return thinking.length > 0 ? { text: thinking.join("\n\n") } : undefined
  }

  if (part === "toolResult") {
    const text = toolResultText({ content: message.content })
    return text.length > 0 ? { text } : undefined
  }

  const image = (content ?? []).find((block) => block.type === "image")
  return image && image.type === "image" ? { data: image.data, mimeType: image.mimeType } : undefined
}

/**
 * Answers the two history requests the server relays to this machine:
 * `history.page` from pi's active branch and `history.blob.get` from the entry
 * the browser named. It reads pi; it never writes.
 */
export class HistoryBridge {
  readonly #read: () => SessionReader | undefined
  readonly #send: (frame: HistoryReply) => void

  constructor(options: HistoryBridgeOptions) {
    this.#read = options.read
    this.#send = options.send
  }

  /** Answer one relayed request. False when it is not a history request this bridge owns. */
  handleFrame(frame: Envelope): boolean {
    if (frame.type === "history.page") {
      if (!checkRead(historyPageRequestSchema, frame)) return false
      this.#page(frame as unknown as HistoryPageRequest)
      return true
    }

    if (frame.type === "history.blob.get") {
      if (!checkRead(historyBlobRequestSchema, frame)) return false
      this.#blob(frame as unknown as HistoryBlobRequest)
      return true
    }

    return false
  }

  #page(request: HistoryPageRequest): void {
    const session = this.#read()
    if (!session) return

    const branch = session.getBranch()
    const pick = pickPage(branch, request, projectOrigins(branch))
    if (!pick) {
      this.#send({
        v: PROTOCOL_VERSION,
        type: "history.page",
        requestId: request.requestId,
        ok: false,
        code: "unknown_cursor",
      })
      return
    }

    const reply: HistoryPageReply = {
      v: PROTOCOL_VERSION,
      type: "history.page",
      requestId: request.requestId,
      leafId: session.getLeafId(),
      entryCount: session.getEntryCount(),
      records: pick.records,
      hasOlder: pick.hasOlder,
      truncatedByBytes: pick.truncatedByBytes,
    }
    this.#send(reply)
  }

  #blob(request: HistoryBlobRequest): void {
    const session = this.#read()
    if (!session) return

    const entry = session.getEntry(request.entryId)
    const body = entry ? bodyOf(entry, request.part) : undefined
    if (!body) {
      this.#send({
        v: PROTOCOL_VERSION,
        type: "history.blob.get",
        requestId: request.requestId,
        ok: false,
        code: "not_found",
      })
      return
    }

    this.#send({
      v: PROTOCOL_VERSION,
      type: "history.blob.get",
      requestId: request.requestId,
      ok: true,
      entryId: request.entryId,
      part: request.part,
      ...body,
    })
  }
}
