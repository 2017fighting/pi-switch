import { spawn } from "node:child_process"
import { basename } from "node:path"
import {
  PROTOCOL_VERSION,
  checkRead,
  completionListRelaySchema,
  completionQueryRelaySchema,
  type CompletionCommand,
  type CompletionFileItem,
  type CompletionListEvent,
  type CompletionModel,
  type CompletionQueryRelay,
  type CompletionResultsEvent,
  type Envelope,
} from "@piswitch/protocol"
import { BUILTIN_COMMANDS } from "./builtins"

/**
 * The composer's two remote answers.
 *
 * The bounded lists (commands, models, thinking levels) are read from pi and
 * pushed: once when the socket opens and again whenever resources change, and
 * on a browser's request. They are small enough to travel whole.
 *
 * `@` completion is a query, never a pushed list: pi emits no file-change
 * event, so a cache would disagree with disk. Each query runs `fd` under the
 * session cwd with the terminal's own flags (`pi-tui/src/autocomplete.ts`) and
 * ranks the result the way the terminal ranks it.
 */

/** The most paths fd may return before the walk is cut, as the terminal asks for. */
export const FD_MAX_RESULTS = 100

/** The most rails the popup shows, as the terminal's own file completion returns. */
export const FILE_COMPLETION_LIMIT = 20

/** pi's `ThinkingLevel` union, in pi's own order (`pi-ai`'s extended levels). */
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const

/** The slice of pi's `Model` that decides which thinking levels apply. */
export interface ThinkingModel {
  reasoning?: boolean
  thinkingLevelMap?: {
    off?: string | null
    minimal?: string | null
    low?: string | null
    medium?: string | null
    high?: string | null
    xhigh?: string | null
    max?: string | null
  }
}

/**
 * pi's own rule (`pi-ai`'s `getSupportedThinkingLevels`), mirrored here because
 * an extension is not handed the session's method: a non-reasoning model has
 * only `off`, `xhigh`/`max` need an explicit mapping, and any level mapped to
 * `null` is unsupported.
 */
export function supportedThinkingLevels(model: ThinkingModel | undefined): string[] {
  if (!model) return [...THINKING_LEVELS]
  if (!model.reasoning) return ["off"]

  return THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level]
    if (mapped === null) return false
    if (level === "xhigh" || level === "max") return mapped !== undefined
    return true
  })
}

/** One path the walk found, in the terminal's own shape (directories keep `/`). */
export interface FdEntry {
  path: string
  isDirectory: boolean
}

/** What one `@` query answered: ranked rails and whether the walk was cut. */
export interface FileWalk {
  items: CompletionFileItem[]
  truncated: boolean
}

function toDisplayPath(value: string): string {
  return value.replace(/\\/g, "/")
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * The terminal's `fd` pattern: a bare name is escaped literally, a path keeps
 * its segments and matches either separator, with the same trailing-separator
 * rule.
 */
export function fdPattern(prefix: string): string {
  const normalized = toDisplayPath(prefix)
  if (!normalized.includes("/")) return escapeRegex(normalized)

  const hasTrailingSeparator = normalized.endsWith("/")
  const trimmed = normalized.replace(/^\/+|\/+$/g, "")
  if (!trimmed) return normalized

  const separatorPattern = "[\\\\/]"
  const segments = trimmed
    .split("/")
    .filter(Boolean)
    .map((segment) => escapeRegex(segment))

  let pattern = segments.join(separatorPattern)
  if (hasTrailingSeparator) pattern += separatorPattern
  return pattern
}

/**
 * The terminal's exact `fd` invocation, with the session cwd as the base:
 * files and directories, following symlinks, hidden entries included, and
 * `.git` excluded three ways so neither the directory nor its contents leak in.
 */
export function fdArgs(cwd: string, prefix: string, maxResults = FD_MAX_RESULTS): string[] {
  const args = [
    "--base-directory",
    cwd,
    "--max-results",
    String(maxResults),
    "--type",
    "f",
    "--type",
    "d",
    "--follow",
    "--hidden",
    "--exclude",
    ".git",
    "--exclude",
    ".git/*",
    "--exclude",
    ".git/**",
  ]

  if (toDisplayPath(prefix).includes("/")) args.push("--full-path")
  if (prefix) args.push("--", fdPattern(prefix))
  return args
}

/** fd's stdout as entries: `./` prefixes dropped, `.git` filtered, `/` means directory. */
export function parseFdOutput(stdout: string): FdEntry[] {
  const entries: FdEntry[] = []

  for (const line of stdout.trim().split("\n").filter(Boolean)) {
    const displayLine = toDisplayPath(line).replace(/^\.\//, "")
    const isDirectory = displayLine.endsWith("/")
    const path = isDirectory ? displayLine.slice(0, -1) : displayLine
    if (path === ".git" || path.startsWith(".git/") || path.includes("/.git/")) continue
    entries.push({ path: displayLine, isDirectory })
  }

  return entries
}

/** The terminal's own path score (higher is better), with a directory bonus. */
function scoreEntry(filePath: string, query: string, isDirectory: boolean): number {
  const fileName = basename(filePath)
  const lowerFileName = fileName.toLowerCase()
  const lowerQuery = query.toLowerCase()

  let score = 0
  if (lowerFileName === lowerQuery) score = 100
  else if (lowerFileName.startsWith(lowerQuery)) score = 80
  else if (lowerFileName.includes(lowerQuery)) score = 50
  else if (filePath.toLowerCase().includes(lowerQuery)) score = 30

  if (isDirectory && score > 0) score += 10
  return score
}

function depthOf(path: string): number {
  return path.split("/").filter(Boolean).length
}

/**
 * The terminal's ordering: score first, then shallower, then shorter, then
 * alphabetical, cut to the rails the popup shows.
 */
export function rankFiles(entries: readonly FdEntry[], query: string): CompletionFileItem[] {
  const scored = entries
    .map((entry) => {
      const path = entry.isDirectory ? entry.path.replace(/\/$/, "") : entry.path
      const score = query ? scoreEntry(path, query, entry.isDirectory) : 1
      return { path, isDirectory: entry.isDirectory, score }
    })
    .filter((entry) => entry.score > 0)

  scored.sort(
    (left, right) =>
      right.score - left.score ||
      depthOf(left.path) - depthOf(right.path) ||
      left.path.length - right.path.length ||
      left.path.localeCompare(right.path),
  )

  return scored.slice(0, FILE_COMPLETION_LIMIT).map((entry) => ({
    path: entry.path,
    label: `${basename(entry.path)}${entry.isDirectory ? "/" : ""}`,
    isDirectory: entry.isDirectory,
  }))
}

function runFd(fdPath: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    let stdout = ""
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(fdPath, args, { stdio: ["ignore", "pipe", "pipe"] })
    } catch {
      resolve("")
      return
    }

    child.stdout?.setEncoding("utf-8")
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk
    })
    child.on("error", () => resolve(""))
    child.on("close", (code) => resolve(code === 0 ? stdout : ""))
  })
}

/** Walk the working directory for one `@` prefix and rank what fd found. */
export async function walkFiles(
  cwd: string,
  prefix: string,
  options: { fdPath?: string; maxResults?: number } = {},
): Promise<FileWalk> {
  const maxResults = options.maxResults ?? FD_MAX_RESULTS
  const entries = parseFdOutput(await runFd(options.fdPath ?? "fd", fdArgs(cwd, prefix, maxResults)))
  const items = rankFiles(entries, prefix)
  return {
    items,
    truncated: entries.length > FILE_COMPLETION_LIMIT || entries.length >= maxResults,
  }
}

/** Everything the bounded lists need from pi, named so tests need no pi process. */
export interface CompletionSource {
  /** pi's discovered slash commands: extension commands, templates and skills. */
  commands(): CompletionCommand[]
  /** The model catalogue this instance can switch to. */
  models(): CompletionModel[]
  /** pi's thinking levels for the current model. */
  thinkingLevels(): string[]
  /** Active `provider/id` model on this instance, if any. */
  currentModel?(): string | null
  /** Active thinking level on this instance, if any. */
  currentThinkingLevel?(): string | undefined
  /** The session working directory the file walk runs under. */
  cwd(): string
}

export interface CompletionBridgeOptions {
  source: CompletionSource
  send(frame: CompletionListEvent | CompletionResultsEvent): void
  /** Runs the file walk; tests pass a scripted one. */
  walk?: (cwd: string, prefix: string) => Promise<FileWalk>
}

/**
 * Answers the browser's two completion requests. It writes the extension-hop
 * frames only: the server stamps the instance id and the seq, and relays the
 * results back to the browser that asked.
 */
export class CompletionBridge {
  readonly #source: CompletionSource
  readonly #send: (frame: CompletionListEvent | CompletionResultsEvent) => void
  readonly #walk: (cwd: string, prefix: string) => Promise<FileWalk>

  constructor(options: CompletionBridgeOptions) {
    this.#source = options.source
    this.#send = options.send
    this.#walk = options.walk ?? ((cwd, prefix) => walkFiles(cwd, prefix))
  }

  /** The bounded lists as one frame: pi's built-ins first, then pi's discovered commands. */
  listEvent(): CompletionListEvent {
    const currentModel = this.#source.currentModel?.()
    const currentThinkingLevel = this.#source.currentThinkingLevel?.()
    return {
      v: PROTOCOL_VERSION,
      type: "completion.list",
      commands: [...BUILTIN_COMMANDS, ...this.#source.commands()],
      models: this.#source.models(),
      thinkingLevels: this.#source.thinkingLevels(),
      ...(currentModel !== undefined ? { currentModel } : {}),
      ...(currentThinkingLevel !== undefined ? { currentThinkingLevel } : {}),
    }
  }

  /** Push the current lists, as on socket open and on a resource change. */
  push(): void {
    this.#send(this.listEvent())
  }

  /** Answer one relayed completion request. False when it is not one this bridge owns. */
  handleFrame(frame: Envelope): boolean {
    if (frame.type === "completion.list") {
      if (!checkRead(completionListRelaySchema, frame)) return false
      this.push()
      return true
    }

    if (frame.type === "completion.query") {
      if (!checkRead(completionQueryRelaySchema, frame)) return false
      void this.#answer(frame as CompletionQueryRelay)
      return true
    }

    return false
  }

  async #answer(query: CompletionQueryRelay): Promise<void> {
    const walk = await this.#walk(this.#source.cwd(), query.prefix)
    this.#send({
      v: PROTOCOL_VERSION,
      type: "completion.results",
      requestId: query.requestId,
      items: walk.items,
      truncated: walk.truncated,
    })
  }
}
