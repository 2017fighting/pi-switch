import type {
  CompletionCommand,
  CompletionFileItem,
  CompletionList,
  CompletionListRequest,
  CompletionModel,
  CompletionQueryRequest,
  CompletionResults,
} from "@piswitch/protocol"
import { fuzzyFilter } from "./fuzzy"

/**
 * The composer's completion state machine, ported from the terminal.
 *
 * `pi-tui/src/autocomplete.ts` decides when the popup opens and what a picked
 * item becomes; `pi-tui/src/fuzzy.ts` (ported next door) ranks it. The rules
 * that matter here:
 *
 * - `/` completes at the start of a line and before the first space, and skills
 *   match on their bare name first, then on their full `skill:` name.
 * - `@` completes anywhere in the line, including `@"a quoted path"`.
 * - Only the bounded lists (commands, models, thinking levels) are pushed; a
 *   file query is answered by the machine's `fd` walk, so nothing is cached.
 */

export interface CompletionItem {
  value: string
  label: string
  description?: string
}

/** What the composer is completing: a `/` command or an `@` path. */
export type CompletionTrigger =
  | { kind: "command"; /** Index of the `/` in the composer text. */ start: number; /** The line text from the `/` on. */ prefix: string }
  | {
      kind: "file"
      /** Index of the `@` in the composer text. */ start: number
      /** The path typed after `@` (or after `@"`). */ prefix: string
      quoted: boolean
    }

const PATH_DELIMITERS = new Set([" ", "\t", '"', "'", "="])
const PATH_WRAPPERS: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">", "`": "`" }

/** The terminal's word separators: whitespace plus CJK punctuation. */
const cjkBreakRegex =
  /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u
const cjkPunctuationRegex = new RegExp(
  `(?:(?=\\p{Punctuation})${cjkBreakRegex.source}|[，．：；！？（）［］｛｝“”‘’…—])`,
  "u",
)
const autocompleteSeparatorRegex = new RegExp(`(?:\\s|${cjkPunctuationRegex.source})`, "u")
const autocompleteBoundaryRegex = new RegExp(`(?:^|${autocompleteSeparatorRegex.source})`, "u")
const tokenStartRegex = new RegExp(`${autocompleteBoundaryRegex.source}$`, "u")

function lineStartOf(text: string, caret: number): number {
  return text.lastIndexOf("\n", caret - 1) + 1
}

function findLastDelimiter(text: string): number {
  let lastDelimiter = -1
  let index = 0
  for (const character of text) {
    index += character.length
    if (PATH_DELIMITERS.has(character) || autocompleteSeparatorRegex.test(character)) {
      lastDelimiter = index - 1
    }
  }
  return lastDelimiter
}

/** Strip opening wrappers before a path: `(~/Dev` -> `~/Dev`. */
function stripLeadingWrappers(token: string): string {
  let result = token
  while (result.length > 0) {
    const closer = PATH_WRAPPERS[result[0]!]
    if (!closer || result.includes(closer, 1)) break
    result = result.slice(1)
  }
  return result
}

function findUnclosedQuoteStart(text: string): number | null {
  let inQuotes = false
  let quoteStart = -1

  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '"') {
      inQuotes = !inQuotes
      if (inQuotes) quoteStart = i
    }
  }

  return inQuotes ? quoteStart : null
}

function isTokenStart(text: string, index: number): boolean {
  let start = index
  while (start > 0 && PATH_WRAPPERS[text[start - 1]!]) start -= 1
  return PATH_DELIMITERS.has(text[start - 1] ?? "") || tokenStartRegex.test(text.slice(0, start))
}

/** The terminal's quoted-prefix rule: an unclosed `"` opens a path. */
function extractQuotedPrefix(text: string): string | null {
  const quoteStart = findUnclosedQuoteStart(text)
  if (quoteStart === null) return null

  if (quoteStart > 0 && text[quoteStart - 1] === "@") {
    if (!isTokenStart(text, quoteStart - 1)) return null
    return text.slice(quoteStart - 1)
  }

  if (!isTokenStart(text, quoteStart)) return null
  return text.slice(quoteStart)
}

/** The `@` token ending at the cursor, or undefined when the cursor is not in one. */
function atToken(line: string): { token: string; quoted: boolean } | undefined {
  const quotedPrefix = extractQuotedPrefix(line)
  if (quotedPrefix?.startsWith('@"')) return { token: quotedPrefix, quoted: true }

  const lastDelimiterIndex = findLastDelimiter(line)
  const candidate = stripLeadingWrappers(lastDelimiterIndex === -1 ? line : line.slice(lastDelimiterIndex + 1))
  if (!candidate.startsWith("@")) return undefined
  return { token: candidate, quoted: false }
}

/** The name typed after a line-leading `/`, before the first space. */
function commandName(line: string): string | undefined {
  const trimmed = line.trimStart()
  if (!trimmed.startsWith("/")) return undefined
  return trimmed.slice(1).split(" ", 1)[0] ?? ""
}

/** The `/` token at the start of the current line, or undefined. */
function commandToken(line: string): { token: string; start: number } | undefined {
  const commandText = line.trimStart()
  if (!commandText.startsWith("/")) return undefined
  if (commandText.indexOf(" ") !== -1) return undefined
  return { token: commandText, start: line.length - commandText.length }
}

/**
 * Which completion the text before the caret calls for, and where its token
 * starts. `@` wins over `/`, as it does in the terminal.
 */
export function detectTrigger(text: string, caret: number): CompletionTrigger | undefined {
  const bounded = Math.max(0, Math.min(caret, text.length))
  const lineStart = lineStartOf(text, bounded)
  const line = text.slice(lineStart, bounded)

  const at = atToken(line)
  if (at) {
    const prefix = at.token.slice(at.quoted ? 2 : 1)
    return { kind: "file", start: bounded - at.token.length, prefix, quoted: at.quoted }
  }

  const command = commandToken(line)
  if (command) {
    return { kind: "command", start: lineStart + command.start, prefix: command.token }
  }

  return undefined
}

/**
 * The picker's items: the command's name, with its argument hint in front of
 * the description exactly as the terminal composes it.
 */
export function commandItems(commands: readonly CompletionCommand[]): CompletionItem[] {
  return commands.map((command) => {
    const hint = command.argumentHint
    const description = hint
      ? command.description
        ? `${hint} — ${command.description}`
        : hint
      : command.description
    return { value: command.name, label: command.name, ...(description ? { description } : {}) }
  })
}

/**
 * Rank commands for the query typed after the `/`. Skills are matched on their
 * bare name first (so `idea` finds `skill:research-idea`), then on their full
 * name for anything the bare-name pass did not already find.
 */
export function matchCommands(commands: readonly CompletionCommand[], query: string): CompletionItem[] {
  const items = commandItems(commands)
  const bareName = (item: CompletionItem) =>
    item.value.startsWith("skill:") ? item.value.slice("skill:".length) : item.value

  const bareNameMatches = fuzzyFilter(items, query, bareName)
  const bareNameMatchSet = new Set(bareNameMatches)
  const fullNameOnlyMatches = fuzzyFilter(
    items.filter((item) => item.value.startsWith("skill:") && !bareNameMatchSet.has(item)),
    query,
    (item) => item.value,
  )

  return [...bareNameMatches, ...fullNameOnlyMatches]
}

/** A command pick replaces `/query` with `/name ` and keeps leading whitespace. */
export function applyCommand(
  text: string,
  caret: number,
  trigger: Extract<CompletionTrigger, { kind: "command" }>,
  item: CompletionItem,
): { text: string; caret: number } {
  const before = text.slice(0, trigger.start)
  const value = `/${item.value} `
  return { text: before + value + text.slice(caret), caret: before.length + value.length }
}

/**
 * A file pick replaces the `@` token with `@path`, quoting a path that has a
 * separator in it. A directory keeps no trailing space so it can be drilled
 * into; a file leaves one.
 */
export function applyFileItem(
  text: string,
  caret: number,
  trigger: Extract<CompletionTrigger, { kind: "file" }>,
  item: CompletionFileItem,
): { text: string; caret: number } {
  const path = item.isDirectory ? `${item.path}/` : item.path
  const needsQuotes = trigger.quoted || autocompleteSeparatorRegex.test(path)
  const value = needsQuotes ? `@"${path}"` : `@${path}`
  const suffix = item.isDirectory ? "" : " "

  const before = text.slice(0, trigger.start)
  const cursorOffset = item.isDirectory && needsQuotes ? value.length - 1 : value.length
  return {
    text: before + value + suffix + text.slice(caret),
    caret: before.length + cursorOffset + suffix.length,
  }
}

/**
 * Why a `/` command cannot be sent, or undefined when it can. A name the
 * machine's list does not know is refused as terminal-only; a built-in the list
 * marks unavailable is refused with the reason the machine gave for it. With no
 * list yet the browser knows nothing, so it does not refuse.
 */
export function commandRefusal(text: string, commands: readonly CompletionCommand[]): string | undefined {
  if (commands.length === 0) return undefined

  for (const line of text.split("\n")) {
    const name = commandName(line)
    if (!name) continue

    const known = commands.find((entry) => entry.name === name)
    if (!known) {
      return `/${name} is not a command PiSwitch knows; it is terminal-only, so it was not sent.`
    }
    if (!known.available) {
      return `/${name} is terminal-only — ${known.description}`
    }
  }

  return undefined
}

/** The bounded lists one instance pushed, kept per instance and dropped with it. */
export interface InstanceCompletion {
  seq: number
  commands: CompletionCommand[]
  models: CompletionModel[]
  thinkingLevels: string[]
  currentModel?: string | null
  currentThinkingLevel?: string
}

/** Apply one list frame, dropping a list older than the one already held. */
export function applyCompletionList(
  current: InstanceCompletion | undefined,
  frame: CompletionList,
): InstanceCompletion {
  if (current && frame.seq <= current.seq) return current
  return {
    seq: frame.seq,
    commands: frame.commands,
    models: frame.models,
    thinkingLevels: frame.thinkingLevels,
    ...(frame.currentModel !== undefined ? { currentModel: frame.currentModel } : {}),
    ...(frame.currentThinkingLevel !== undefined ? { currentThinkingLevel: frame.currentThinkingLevel } : {}),
  }
}

/** Drop an instance's cached lists; called when it leaves. */
export function forgetCompletion<T>(cache: Record<string, T>, instanceId: string): Record<string, T> {
  if (!(instanceId in cache)) return cache
  const { [instanceId]: _gone, ...rest } = cache
  return rest
}

/** The files one `@` query answered, and the query it answered. */
export interface FileCompletion {
  requestId: string
  prefix: string
  items: CompletionFileItem[]
  truncated: boolean
}

export function applyCompletionResults(
  frame: CompletionResults,
  prefix: string,
): FileCompletion {
  return { requestId: frame.requestId, prefix, items: frame.items, truncated: frame.truncated }
}

/** Ask the selected instance for its bounded lists. */
export function completionListRequest(instanceId: string): CompletionListRequest {
  return { v: 1, type: "completion.list", instanceId }
}

/** Ask the selected instance to walk its working directory for an `@` prefix. */
export function completionQueryRequest(
  instanceId: string,
  requestId: string,
  prefix: string,
): CompletionQueryRequest {
  return { v: 1, type: "completion.query", instanceId, requestId, prefix }
}
