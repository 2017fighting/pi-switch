import {
  PROTOCOL_VERSION,
  checkRead,
  cmdInfoSchema,
  type CmdInfo,
  type Envelope,
  type ResInfoEvent,
} from "@piswitch/protocol"
import type { SessionEntryLike } from "./history"

/**
 * The information commands (#26): a session readout and an HTML export.
 *
 * `/changelog`, `/hotkeys`, `/share` and `/import` are not implemented here.
 * pi exposes no extension API for their content or their side effects — the
 * changelog and the keybinding table live in the CLI, sharing posts to a remote
 * service, and importing needs a file path plus the command context — so they
 * stay terminal-only and the browser refuses them with that reason. Inventing a
 * second source for them would drift from the terminal.
 */
export interface InfoTarget {
  /** The active branch, root first. */
  branch(): SessionEntryLike[]
  contextUsage(): { tokens: number | null; contextWindow: number; percent: number | null } | undefined
  modelId(): string | undefined
  sessionName(): string | undefined
  sessionId(): string
}

export interface InfoBridgeOptions {
  target: InfoTarget
  send: (frame: ResInfoEvent) => void
}

/** Escape the few characters that would break out of the exported document. */
export function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function messageText(entry: SessionEntryLike): string | undefined {
  const message = (entry as { message?: { content?: unknown; role?: string } }).message
  if (!message) return undefined
  const content = message.content
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return undefined
  const parts: string[] = []
  for (const block of content) {
    const typed = block as { type?: string; text?: string }
    if (typed.type === "text" && typeof typed.text === "string") parts.push(typed.text)
  }
  return parts.length > 0 ? parts.join("\n") : undefined
}

/** A readable summary of the session, counting what the transcript actually holds. */
export function sessionReport(target: InfoTarget): string {
  const branch = target.branch()
  const counts = { user: 0, assistant: 0, toolResult: 0, custom: 0, compaction: 0 }
  for (const entry of branch) {
    const kind = (entry as { type?: string }).type
    if (kind === "compaction") {
      counts.compaction += 1
      continue
    }
    const role = (entry as { message?: { role?: string } }).message?.role
    if (role === "user") counts.user += 1
    else if (role === "assistant") counts.assistant += 1
    else if (role === "toolResult") counts.toolResult += 1
    else if (role === "custom" || kind === "custom_message") counts.custom += 1
  }

  const usage = target.contextUsage()
  const lines = [
    `session  ${target.sessionName() ?? "(unnamed)"}`,
    `id       ${target.sessionId()}`,
    `model    ${target.modelId() ?? "unknown"}`,
    "",
    `user messages       ${counts.user}`,
    `assistant messages  ${counts.assistant}`,
    `tool results        ${counts.toolResult}`,
    `custom entries      ${counts.custom}`,
    `compactions         ${counts.compaction}`,
    `entries on branch   ${branch.length}`,
  ]
  if (usage) {
    const percent = usage.percent === null ? "" : ` (${usage.percent}%)`
    const tokens = usage.tokens === null ? "unknown" : `${usage.tokens}`
    lines.push("", `context  ${tokens} / ${usage.contextWindow} tokens${percent}`)
  }
  return `${lines.join("\n")}\n`
}

/** A minimal, self-contained page: PiSwitch's export, not a copy of pi's. */
export function exportDocument(target: InfoTarget, now = new Date()): string {
  const roles: Array<{ role: string; text: string }> = []
  for (const entry of target.branch()) {
    const kind = (entry as { type?: string }).type
    const role = (entry as { message?: { role?: string } }).message?.role
    const text = messageText(entry)
    if (!text) continue
    roles.push({ role: role ?? kind ?? "entry", text })
  }

  const body = roles
    .map(
      (item) =>
        `<article class="entry ${escapeHtml(item.role)}"><h2>${escapeHtml(item.role)}</h2><pre>${escapeHtml(item.text)}</pre></article>`,
    )
    .join("\n")

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${escapeHtml(target.sessionName() ?? "pi session")}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:72ch;margin:2rem auto;padding:0 1rem;color:#1a1a1a}
h1{font-size:1.1rem;font-weight:600}h2{font-size:.7rem;text-transform:uppercase;letter-spacing:.08em;color:#666;margin:0 0 .3rem}
pre{white-space:pre-wrap;margin:0;font:13px/1.45 ui-monospace,monospace}
.entry{border-top:1px solid #e5e5e5;padding:.9rem 0}
.user pre{font-family:inherit}.meta{color:#888;font-size:.75rem}</style></head>
<body><h1>${escapeHtml(target.sessionName() ?? "pi session")}</h1>
<p class="meta">${escapeHtml(target.sessionId())} · exported ${now.toISOString()} · PiSwitch</p>
${body}
</body></html>
`
}

function safeFilename(name: string | undefined, sessionId: string): string {
  const base = (name ?? "pi-session").replaceAll(/[^a-zA-Z0-9._-]+/g, "-").replaceAll(/^-+|-+$/g, "")
  return `${base || sessionId}.html`
}

export class InfoBridge {
  readonly #target: InfoTarget
  readonly #send: (frame: ResInfoEvent) => void

  constructor(options: InfoBridgeOptions) {
    this.#target = options.target
    this.#send = options.send
  }

  handleFrame(frame: Envelope): void {
    if (frame.type !== "cmd.info") return
    if (!checkRead(cmdInfoSchema, frame)) return
    this.#run(frame as CmdInfo)
  }

  #run(command: CmdInfo): void {
    try {
      if (command.action === "session") {
        this.#send({
          v: PROTOCOL_VERSION,
          type: "res.info",
          requestId: command.requestId,
          action: command.action,
          ok: true,
          text: sessionReport(this.#target),
        })
        return
      }

      this.#send({
        v: PROTOCOL_VERSION,
        type: "res.info",
        requestId: command.requestId,
        action: command.action,
        ok: true,
        html: exportDocument(this.#target),
        filename: safeFilename(this.#target.sessionName(), this.#target.sessionId()),
      })
    } catch (error) {
      this.#send({
        v: PROTOCOL_VERSION,
        type: "res.info",
        requestId: command.requestId,
        action: command.action,
        ok: false,
        error: error instanceof Error ? error.message : "info_failed",
      })
    }
  }
}
