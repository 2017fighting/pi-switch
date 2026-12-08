import {
  PROTOCOL_VERSION,
  checkRead,
  cmdSessionListSchema,
  cmdSessionSchema,
  cmdSessionTreeSchema,
  sessionTargetMissing,
  type CmdSession,
  type CmdSessionList,
  type CmdSessionTree,
  type Envelope,
  type ResErrorEvent,
  type ResSessionEvent,
  type ResSessionListEvent,
  type ResSessionTreeEvent,
  type SessionSummary,
  type SessionTreeEntry,
} from "@piswitch/protocol"

/** What a picker draws for `/tree`, `/fork` and `/clone`: the entries and where the leaf is. */
export interface SessionTree {
  leafId: string | null
  entries: SessionTreeEntry[]
}

/**
 * The node `sessionManager.getTree()` hands back, named without importing pi so
 * the projection is testable without a pi process.
 */
export interface SessionTreeNode {
  entry: {
    id: string
    parentId: string | null
    type: string
    timestamp: string
    message?: { role?: string; content?: unknown }
    customType?: string
  }
  children: SessionTreeNode[]
}

/** pi's two fork shapes: `/fork` restores the prompt at the entry, `/clone` does not. */
export type ForkPosition = "before" | "at"

/** pi's answer to a session replacement: `cancelled` means nothing moved. */
export interface LifecycleOutcome {
  cancelled: boolean
}

/** Everything the lifecycle bridge needs from pi, named so tests need no pi process. */
export interface LifecycleTarget {
  /** End this binding and start an empty session; pi then emits `session_shutdown`, then `session_start`. */
  newSession(): Promise<LifecycleOutcome>
  /** End this binding and bind the session file at `sessionPath`. */
  switchSession(sessionPath: string): Promise<LifecycleOutcome>
  /** Move the leaf inside this session; the instance survives and projects `session.tree`. */
  navigateTree(entryId: string): Promise<LifecycleOutcome>
  fork(entryId: string, position: ForkPosition): Promise<LifecycleOutcome>
  /** Re-evaluate the extension: the binding ends and a new instance begins. */
  reload(): Promise<void>
  /** Ask the terminal pi to exit. The instance ends with the process. */
  shutdown(): void
  /** The sessions on this machine a `/resume` picker can switch to. */
  listSessions(): Promise<SessionSummary[]>
  sessionTree(): SessionTree
  /** Current leaf entry id for `/clone` when no explicit entryId is sent. */
  leafId?(): string | null
}

export type LifecycleResponse = ResSessionEvent | ResSessionListEvent | ResSessionTreeEvent | ResErrorEvent

export interface LifecycleBridgeOptions {
  target: LifecycleTarget
  send(frame: LifecycleResponse): void
}

/** How much of an entry's text a picker shows; the transcript is where the rest is read. */
const PREVIEW_MAX_CHARS = 120

/**
 * pi's session tree, flattened for a picker: every entry of every branch in tree
 * order, with the depth a picker indents by. Reading the tree is a pure
 * projection, so the browser never has to know pi's entry shapes.
 */
export function projectSessionTree(nodes: readonly SessionTreeNode[], leafId: string | null): SessionTree {
  const entries: SessionTreeEntry[] = []

  const visit = (level: readonly SessionTreeNode[], depth: number) => {
    for (const node of level) {
      entries.push(entryOf(node, depth))
      visit(node.children, depth + 1)
    }
  }

  visit(nodes, 0)
  return { leafId, entries }
}

function entryOf(node: SessionTreeNode, depth: number): SessionTreeEntry {
  const { entry } = node
  return {
    entryId: entry.id,
    parentId: entry.parentId,
    kind: entry.type,
    role: entry.message?.role ?? null,
    depth,
    preview: previewOf(entry),
    at: timestampOf(entry.timestamp),
  }
}

/** The one line that tells entries apart: a message's text, or what kind of entry it is. */
function previewOf(entry: SessionTreeNode["entry"]): string {
  const text = messageText(entry.message?.content).replace(/\s+/g, " ").trim()
  if (text.length > 0) return text.slice(0, PREVIEW_MAX_CHARS)
  return entry.customType ?? entry.type
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""

  return content
    .flatMap((block) =>
      typeof block === "object" && block !== null && (block as { type?: unknown }).type === "text"
        ? [String((block as { text?: unknown }).text ?? "")]
        : [],
    )
    .join(" ")
}

function timestampOf(timestamp: string): number {
  const at = Date.parse(timestamp)
  return Number.isNaN(at) ? 0 : at
}

/** A target the protocol already required, named so the action code needs no assertion. */
function required(target: string | undefined): string {
  if (!target) throw new Error("a lifecycle target went missing after validation")
  return target
}

/**
 * The browser's session lifecycle: `/new`, `/resume`, `/tree`, `/fork`,
 * `/clone`, `/reload` and `/quit`, each executed by pi's own API through
 * `LifecycleTarget`, plus the two relays the pickers need (the session list and
 * the session tree).
 *
 * PiSwitch never drives these with prompt text: pi's built-in commands do not
 * execute when sent as a prompt, and a fabricated `/new` would land in the
 * conversation instead.
 */
export class LifecycleBridge {
  readonly #target: LifecycleTarget
  readonly #send: (frame: LifecycleResponse) => void

  constructor(options: LifecycleBridgeOptions) {
    this.#target = options.target
    this.#send = options.send
  }

  /** Dispatch one frame relayed by the server. Frames this bridge does not own are ignored. */
  async handleFrame(frame: Envelope): Promise<void> {
    if (frame.type === "cmd.session") {
      if (checkRead(cmdSessionSchema, frame)) await this.#session(frame as CmdSession)
      return
    }

    if (frame.type === "cmd.session_list") {
      if (checkRead(cmdSessionListSchema, frame)) await this.#list(frame as CmdSessionList)
      return
    }

    if (frame.type === "cmd.session_tree") {
      if (checkRead(cmdSessionTreeSchema, frame)) this.#tree(frame as CmdSessionTree)
    }
  }

  async #session(command: CmdSession): Promise<void> {
    const cloneLeaf = command.action === "clone" ? (command.entryId ?? this.#target.leafId?.() ?? undefined) : undefined
    if (sessionTargetMissing(command) || (command.action === "clone" && !cloneLeaf)) {
      this.#fail(command.requestId, "session_target_missing")
      return
    }

    try {
      const cancelled = await this.#perform(command)
      this.#send({
        v: PROTOCOL_VERSION,
        type: "res.session",
        requestId: command.requestId,
        ok: true,
        action: command.action,
        cancelled,
      })
    } catch {
      this.#fail(command.requestId, "session_failed")
    }
  }

  /** The action-to-pi mapping. Everything but `/tree` ends this binding; `/quit` ends the process. */
  async #perform(command: CmdSession): Promise<boolean> {
    switch (command.action) {
      case "new":
        return (await this.#target.newSession()).cancelled
      case "resume":
        return (await this.#target.switchSession(required(command.sessionPath))).cancelled
      case "tree":
        return (await this.#target.navigateTree(required(command.entryId))).cancelled
      case "fork":
        return (await this.#target.fork(required(command.entryId), "before")).cancelled
      case "clone":
        return (await this.#target.fork(required(command.entryId ?? this.#target.leafId?.() ?? undefined), "at")).cancelled
      case "reload":
        await this.#target.reload()
        return false
      case "quit":
        this.#target.shutdown()
        return false
    }
  }

  async #list(command: CmdSessionList): Promise<void> {
    try {
      const sessions = await this.#target.listSessions()
      this.#send({ v: PROTOCOL_VERSION, type: "res.session_list", requestId: command.requestId, sessions })
    } catch {
      this.#fail(command.requestId, "session_list_failed")
    }
  }

  #tree(command: CmdSessionTree): void {
    try {
      const tree = this.#target.sessionTree()
      this.#send({
        v: PROTOCOL_VERSION,
        type: "res.session_tree",
        requestId: command.requestId,
        leafId: tree.leafId,
        entries: tree.entries,
      })
    } catch {
      this.#fail(command.requestId, "session_tree_failed")
    }
  }

  #fail(requestId: string, code: string): void {
    this.#send({ v: PROTOCOL_VERSION, type: "res.error", requestId, code })
  }
}
