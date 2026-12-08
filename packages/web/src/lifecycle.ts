import {
  PROTOCOL_VERSION,
  sessionTargetField,
  type CmdSessionListRequest,
  type CmdSessionRequest,
  type CmdSessionTreeRequest,
  type SessionAction,
  type SessionSummary,
  type SessionTreeEntry,
} from "@piswitch/protocol"

/** The seven session lifecycle commands a browser can run against a terminal pi. */
export type LifecycleAction = SessionAction

export interface LifecycleConfirmation {
  title: string
  /** What happens to this instance and to the terminal, in words that name it. */
  body: string
  confirmLabel: string
}

/**
 * Where a picker's choices come from: the sessions on the machine (`/resume`),
 * the whole session tree (`/tree`), or the user messages a branch can start
 * from (`/fork`, `/clone`).
 */
export type LifecyclePickerSource = "sessions" | "tree" | "forkPoints"

export interface LifecyclePicker {
  source: LifecyclePickerSource
  title: string
  /** What to say when the machine has nothing to offer. */
  empty: string
}

export interface LifecycleCommandSpec {
  action: LifecycleAction
  /** The command as a person types it in the terminal. */
  name: string
  label: string
  /** True when the binding ends and the tree gains a new instance (or loses this one). */
  endsInstance: boolean
  confirmation?: LifecycleConfirmation
  picker?: LifecyclePicker
}

/**
 * What each of the seven commands does, in the order they are offered. Only
 * `/tree` leaves the instance alive — it moves the leaf inside the same
 * session. The three that end the instance without asking for a choice confirm
 * first, and the confirmation names the consequence rather than asking a bare
 * question.
 */
export const LIFECYCLE_COMMANDS: LifecycleCommandSpec[] = [
  {
    action: "new",
    name: "/new",
    label: "New session",
    endsInstance: true,
    confirmation: {
      title: "Start a new session?",
      body: "pi ends this session on the terminal and starts an empty one. This instance leaves the tree and the new session joins it as another instance.",
      confirmLabel: "Start new session",
    },
  },
  {
    action: "resume",
    name: "/resume",
    label: "Resume…",
    endsInstance: true,
    picker: { source: "sessions", title: "Resume a session", empty: "No sessions on this machine." },
  },
  {
    action: "tree",
    name: "/tree",
    label: "Session tree…",
    endsInstance: false,
    picker: { source: "tree", title: "Move within the session tree", empty: "This session has no entries yet." },
  },
  {
    action: "fork",
    name: "/fork",
    label: "Fork…",
    endsInstance: true,
    picker: {
      source: "forkPoints",
      title: "Fork from a message",
      empty: "No messages to branch from",
    },
  },
  {
    action: "clone",
    name: "/clone",
    label: "Clone…",
    endsInstance: true,
    confirmation: {
      title: "Clone this session?",
      body: "Copies the current session state into a new session file and continues there. The original session stays untouched.",
      confirmLabel: "Clone session",
    },
  },
  {
    action: "reload",
    name: "/reload",
    label: "Reload…",
    endsInstance: true,
    confirmation: {
      title: "Reload pi's extensions?",
      body: "pi re-reads its extensions, skills and prompts on the terminal. This instance leaves the tree and the reloaded one joins as a new instance.",
      confirmLabel: "Reload",
    },
  },
  {
    action: "quit",
    name: "/quit",
    label: "Quit…",
    endsInstance: true,
    confirmation: {
      title: "End the terminal pi?",
      body: "Running /quit closes the pi process on your terminal. This instance leaves the tree and nothing replaces it.",
      confirmLabel: "Quit pi",
    },
  },
]

export function commandSpec(action: LifecycleAction): LifecycleCommandSpec {
  const spec = LIFECYCLE_COMMANDS.find((command) => command.action === action)
  if (!spec) throw new Error(`unknown lifecycle command: ${action}`)
  return spec
}

export function endsInstance(action: LifecycleAction): boolean {
  return commandSpec(action).endsInstance
}

export function opensPicker(action: LifecycleAction): boolean {
  return commandSpec(action).picker !== undefined
}

/** One choice a picker offers; `id` is what the command carries back to the machine. */
export interface PickerOption {
  id: string
  label: string
  detail?: string
  depth: number
  /** Branch-only indentation level used by the session tree picker. */
  indent?: number
  /** True when the node lies on the active root-to-leaf path. */
  active?: boolean
  /** True when the node is the current leaf of the session. */
  isCurrent?: boolean
  /** Short badge label (user, assistant, toolResult, compaction, ...). */
  roleTag?: string
  /** ASCII/box-drawing connector shown before branched entries. */
  connector?: string
}

/** What the sheet is doing: asking, waiting on the machine, or showing what it got. */
export type LifecycleSheet =
  | { step: "closed" }
  | { step: "confirm"; action: LifecycleAction }
  | { step: "pick"; action: LifecycleAction; status: "loading" }
  | { step: "pick"; action: LifecycleAction; status: "ready"; options: PickerOption[] }
  | { step: "pick"; action: LifecycleAction; status: "failed"; message: string }

/** Opening a command: a confirmation where there is a consequence, a picker where there is a choice. */
export function sheetOpened(action: LifecycleAction): LifecycleSheet {
  if (commandSpec(action).confirmation) return { step: "confirm", action }
  return { step: "pick", action, status: "loading" }
}

export function pickerFilled(sheet: LifecycleSheet, options: PickerOption[]): LifecycleSheet {
  if (sheet.step !== "pick") return sheet
  return { step: "pick", action: sheet.action, status: "ready", options }
}

export function pickerFailed(sheet: LifecycleSheet, message: string): LifecycleSheet {
  if (sheet.step !== "pick") return sheet
  return { step: "pick", action: sheet.action, status: "failed", message }
}

/** pi's own session name, or the first thing said in a session that has none. */
function sessionLabel(session: SessionSummary): string {
  if (session.name) return session.name
  if (session.firstMessage.trim().length > 0) return session.firstMessage.trim()
  return session.path
}

/** The minute a session was last written, in a form two sessions can be told apart by. */
function modifiedLabel(modifiedAt: number): string {
  return new Date(modifiedAt).toISOString().slice(0, 16).replace("T", " ")
}

export function sessionPickerOptions(sessions: SessionSummary[]): PickerOption[] {
  return sessions.map((session) => ({
    id: session.path,
    label: sessionLabel(session),
    detail: `${session.messageCount} messages · ${modifiedLabel(session.modifiedAt)}`,
    depth: 0,
  }))
}

/** The whole session tree, indented by branch; the leaf is marked as where the session stands. */
export function treePickerOptions(entries: SessionTreeEntry[], leafId: string | null): PickerOption[] {
  return entries.map((entry) => ({
    id: entry.entryId,
    label: entry.preview,
    detail: entry.entryId === leafId ? `${entry.kind} · current` : entry.kind,
    depth: entry.depth,
  }))
}

const SKIPPED_TREE_KINDS = new Set([
  "thinking_level_change",
  "model_change",
  "session_info",
  "custom",
])

/**
 * Format session tree entries for the `/tree` picker using branch-only indentation
 * (matching pi's tree selector): linear message chains stay flush-left at indent 0
 * and only true forks/branches indent rightward, keeping deep sessions readable.
 */
export function treeDisplayOptions(entries: SessionTreeEntry[], leafId: string | null): PickerOption[] {
  const byId = new Map<string, SessionTreeEntry>()
  for (const entry of entries) byId.set(entry.entryId, entry)

  const activeIds = new Set<string>()
  let cursor = leafId
  while (cursor) {
    if (activeIds.has(cursor)) break
    activeIds.add(cursor)
    cursor = byId.get(cursor)?.parentId ?? null
  }

  const visible = entries.filter(
    (entry) => entry.entryId === leafId || !SKIPPED_TREE_KINDS.has(entry.kind),
  )
  const visibleIds = new Set(visible.map((entry) => entry.entryId))

  const visibleParentOf = new Map<string, string | null>()
  const visibleChildren = new Map<string | null, string[]>()
  for (const entry of visible) {
    let parentId = entry.parentId
    const seen = new Set<string>()
    while (parentId && !visibleIds.has(parentId)) {
      if (seen.has(parentId)) {
        parentId = null
        break
      }
      seen.add(parentId)
      parentId = byId.get(parentId)?.parentId ?? null
    }
    visibleParentOf.set(entry.entryId, parentId)
    const siblings = visibleChildren.get(parentId) ?? []
    siblings.push(entry.entryId)
    visibleChildren.set(parentId, siblings)
  }

  const rootsMultiple = (visibleChildren.get(null)?.length ?? 0) > 1
  const indentMap = new Map<string, number>()

  return visible.map((entry) => {
    const parentId = visibleParentOf.get(entry.entryId) ?? null
    const siblings = visibleChildren.get(parentId) ?? []
    const parentBranches = parentId === null ? rootsMultiple : siblings.length > 1
    const parentIndent = parentId === null ? 0 : (indentMap.get(parentId) ?? 0)
    const indent = parentBranches ? parentIndent + 1 : parentIndent
    indentMap.set(entry.entryId, indent)

    const isLastSibling = siblings[siblings.length - 1] === entry.entryId
    const connector = parentBranches ? (isLastSibling ? "└─ " : "├─ ") : undefined
    const roleTag = entry.role ?? entry.kind
    const isCurrent = entry.entryId === leafId
    const active = activeIds.has(entry.entryId)
    const detail = isCurrent ? `${roleTag} · current` : roleTag

    return {
      id: entry.entryId,
      label: entry.preview,
      detail,
      depth: entry.depth,
      indent,
      active,
      isCurrent,
      roleTag,
      ...(connector ? { connector } : {}),
    }
  })
}

/** Only a user message is a point a branch can start from. */
export function forkPointOptions(entries: SessionTreeEntry[]): PickerOption[] {
  return entries
    .filter((entry) => entry.role === "user")
    .map((entry) => ({ id: entry.entryId, label: entry.preview, detail: entry.kind, depth: entry.depth }))
}

/** The picker's choices, from whichever relay answered. */
export function pickerOptionsFor(
  source: LifecyclePickerSource,
  answer: { sessions?: SessionSummary[]; entries?: SessionTreeEntry[]; leafId?: string | null },
): PickerOption[] {
  if (source === "sessions") return sessionPickerOptions(answer.sessions ?? [])
  if (source === "tree") return treePickerOptions(answer.entries ?? [], answer.leafId ?? null)
  return forkPointOptions(answer.entries ?? [])
}

/**
 * The lifecycle command for one choice. The protocol owns which field an action
 * names — a session file for `/resume`, an entry for `/tree`, `/fork` and
 * `/clone` — so the browser never guesses.
 */
export function lifecycleCommandFor(
  instanceId: string,
  requestId: string,
  action: LifecycleAction,
  pickedId?: string,
): CmdSessionRequest {
  const field = sessionTargetField(action)
  return {
    v: PROTOCOL_VERSION,
    type: "cmd.session",
    instanceId,
    requestId,
    action,
    ...(field && pickedId ? { [field]: pickedId } : {}),
  }
}

export function sessionListRequest(instanceId: string, requestId: string): CmdSessionListRequest {
  return { v: PROTOCOL_VERSION, type: "cmd.session_list", instanceId, requestId }
}

export function sessionTreeRequest(instanceId: string, requestId: string): CmdSessionTreeRequest {
  return { v: PROTOCOL_VERSION, type: "cmd.session_tree", instanceId, requestId }
}

/**
 * The notice the tree keeps after an instance-ending command: the instance the
 * reader was in is gone, and this is what replaced it — or, for `/quit`, that
 * nothing did.
 */
export function leftNotice(action: LifecycleAction): string {
  switch (action) {
    case "new":
      return "/new started a fresh session on the terminal. It joins the tree as a new instance."
    case "resume":
      return "/resume bound the terminal to another session. It joins the tree as a new instance."
    case "fork":
      return "/fork branched the session at the message chosen on the terminal. The branch joins the tree as a new instance."
    case "clone":
      return "/clone copied the current session state into a new session. The clone joins the tree as a new instance."
    case "reload":
      return "pi reloaded its extensions. The reloaded session joins the tree as a new instance."
    case "quit":
      return "The terminal pi exited, so this instance left the tree — nothing replaces it."
    case "tree":
      return "The session moved to another point in its tree. The instance is still here."
  }
}

/** pi can refuse a replacement; then nothing moved and the browser stays where it was. */
export function cancelledNotice(action: LifecycleAction): string {
  return `pi cancelled ${commandSpec(action).name}. Nothing moved.`
}
