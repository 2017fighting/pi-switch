import type { HistoryBlobPart, InstanceView, RecordBlock, TranscriptRecord } from "@piswitch/protocol"
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Composer, type ComposerNotice } from "./ComposerView"
import { LifecycleCommands } from "./LifecycleView"
import { composerActions, type ComposerAction } from "./composer"
import type { FileCompletion, InstanceCompletion } from "./completion"
import type { LifecycleAction } from "./lifecycle"
import {
  bodyKey,
  toolSummary,
  type FetchedBody,
  type StreamingTurn,
  type TranscriptItem,
  type TranscriptState,
} from "./transcript"

const ROLE_LABEL: Record<string, string> = {
  user: "User",
  assistant: "Assistant",
  custom: "Message",
  toolResult: "Tool result",
}

/** How close to the top or bottom counts as "at the edge" of the scrollport. */
const EDGE_PX = 48

export interface BodyLookup {
  bodies?: Record<string, FetchedBody>
  onFetchBody?(entryId: string, part: HistoryBlobPart): void
}

function recordTone(record: TranscriptRecord): "normal" | "error" {
  if (record.role === "toolResult") {
    return record.blocks.some((block) => block.type === "toolResult" && block.isError) ? "error" : "normal"
  }
  const meta = record.meta as { stopReason?: string } | undefined
  return meta?.stopReason === "error" || meta?.stopReason === "aborted" ? "error" : "normal"
}

/** Render inline backticks safely into React nodes without HTML injection. */
function InlineText({ text, keyPrefix }: { text: string; keyPrefix: string }) {
  const parts = text.split(/(`[^`\n]+`)/g)
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
          return <code key={`${keyPrefix}-${index}`}>{part.slice(1, -1)}</code>
        }
        return <Fragment key={`${keyPrefix}-${index}`}>{part}</Fragment>
      })}
    </>
  )
}

/** Split markdown-style fenced code blocks from prose while preserving plain text. */
function RichText({ text, streamingCaret }: { text: string; streamingCaret?: boolean }) {
  const segments: Array<{ kind: "text"; content: string } | { kind: "code"; lang: string; content: string }> = []
  const fenceRegex = /```([^\n`]*)\n([\s\S]*?)```/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = fenceRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: "text", content: text.slice(lastIndex, match.index) })
    }
    segments.push({ kind: "code", lang: match[1]?.trim() || "text", content: match[2] ?? "" })
    lastIndex = fenceRegex.lastIndex
  }
  if (lastIndex < text.length) {
    segments.push({ kind: "text", content: text.slice(lastIndex) })
  }
  if (segments.length === 0 && streamingCaret) {
    return (
      <p className="msg-text">
        <span className="streaming-caret" aria-hidden="true" />
      </p>
    )
  }

  return (
    <>
      {segments.map((segment, index) => {
        const isLast = index === segments.length - 1
        if (segment.kind === "code") {
          return (
            <div className="code-block" key={index}>
              <div className="code-block-head">
                <span>Snippet</span>
                <span>{segment.lang}</span>
              </div>
              <pre role="region" aria-label={`${segment.lang} code snippet`} tabIndex={0}>
                <code>{segment.content}</code>
              </pre>
            </div>
          )
        }
        return (
          <p key={index} className="msg-text">
            <InlineText text={segment.content} keyPrefix={`seg-${index}`} />
            {isLast && streamingCaret ? <span className="streaming-caret" aria-hidden="true" /> : null}
          </p>
        )
      })}
    </>
  )
}

function TextList({ blocks }: { blocks: RecordBlock[] }) {
  return (
    <>
      {blocks.map((block, index) =>
        block.type === "text" ? <RichText key={index} text={block.text} /> : null,
      )}
    </>
  )
}

function BodyControl({
  entryId,
  part,
  body,
  onFetchBody,
  label,
}: {
  entryId: string | undefined
  part: HistoryBlobPart
  body: FetchedBody | undefined
  onFetchBody?(entryId: string, part: HistoryBlobPart): void
  label: string
}) {
  if (!entryId) return <span className="cap-note">The full body is not addressable.</span>
  if (body?.state === "loading") return <span className="cap-note">Loading {label}…</span>
  if (body?.state === "missing") return <span className="cap-note">The {label} is no longer on the terminal.</span>
  if (body?.state === "ready" || body?.state === "image") return null

  return (
    <button
      type="button"
      className="chip-btn body-button"
      onClick={() => onFetchBody?.(entryId, part)}
      disabled={!onFetchBody}
    >
      Load full {label}
    </button>
  )
}

function ThinkingDisclosure({
  text,
  truncated,
  entryId,
  bodies,
  onFetchBody,
}: {
  text: string
  truncated: boolean
  entryId?: string
  bodies?: Record<string, FetchedBody>
  onFetchBody?(entryId: string, part: HistoryBlobPart): void
}) {
  const body = entryId ? bodies?.[bodyKey(entryId, "thinking")] : undefined
  const full = body?.state === "ready" ? body.text : undefined

  return (
    <details className="disclosure-block thinking-block">
      <summary>
        <span className="disclosure-summary-left">
          <span className="disclosure-chevron" aria-hidden="true">
            ▸
          </span>
          <strong>Thinking</strong>
          <span className="muted thinking-collapsed-hint">
            · collapsed by default{truncated && full === undefined ? " · capped" : ""}
          </span>
          {truncated && full === undefined ? <span className="muted thinking-open-hint">· capped</span> : null}
        </span>
        <span className="pill neutral thinking-expand-pill">Expand</span>
        <span className="pill neutral thinking-collapse-pill">Collapse</span>
      </summary>
      <div className="disclosure-body">
        <p className="thinking-copy">{full ?? text}</p>
        {truncated ? (
          <div className="cap-bar">
            <span>Thinking preview capped</span>
            <BodyControl
              entryId={entryId}
              part="thinking"
              body={body}
              onFetchBody={onFetchBody}
              label="thinking"
            />
          </div>
        ) : null}
      </div>
    </details>
  )
}

function ImageCard({
  block,
  bodies,
  onFetchBody,
}: {
  block: Extract<RecordBlock, { type: "image" }>
  bodies?: Record<string, FetchedBody>
  onFetchBody?(entryId: string, part: HistoryBlobPart): void
}) {
  const body = block.ref ? bodies?.[bodyKey(block.ref, "image")] : undefined

  if (body?.state === "image") {
    return (
      <figure className="image-entry">
        <img src={`data:${body.mimeType};base64,${body.data}`} alt={body.mimeType || "image"} />
        <figcaption>
          <span className="mono">{body.mimeType}</span>
          <span className="pill neutral">Loaded</span>
        </figcaption>
      </figure>
    )
  }

  return (
    <figure className="image-entry">
      <div className="image-placeholder" aria-hidden="true">
        ▣
      </div>
      <figcaption>
        <span className="mono">{block.mimeType || "image"}</span>
        <BodyControl entryId={block.ref || undefined} part="image" body={body} onFetchBody={onFetchBody} label="image" />
      </figcaption>
    </figure>
  )
}

function ToolResultCard({
  block,
  entryId,
  bodies,
  onFetchBody,
}: {
  block: Extract<RecordBlock, { type: "toolResult" }>
  entryId?: string
  bodies?: Record<string, FetchedBody>
  onFetchBody?(entryId: string, part: HistoryBlobPart): void
}) {
  const body = entryId ? bodies?.[bodyKey(entryId, "toolResult")] : undefined
  const full = body?.state === "ready" ? body.text : undefined

  return (
    <details className="disclosure-block tool-card" data-status={block.isError ? "error" : "ok"}>
      <summary>
        <span className="disclosure-summary-left">
          <span className="disclosure-chevron" aria-hidden="true">
            ▸
          </span>
          <span className="mono tool-name">{block.toolName}</span>
        </span>
        <span className="tool-status" data-status={block.isError ? "error" : "ok"}>
          {block.isError ? "✗ failed" : "✓ done"}
        </span>
      </summary>
      <div className="disclosure-body">
        <pre role="region" aria-label={`${block.toolName} output`} tabIndex={0}>
          <code>{full ?? block.text}</code>
        </pre>
        {block.truncated ? (
          <div className="cap-bar">
            <span>{full ? "Full output loaded" : "Output capped in snapshot"}</span>
            <BodyControl
              entryId={entryId}
              part="toolResult"
              body={body}
              onFetchBody={onFetchBody}
              label="output"
            />
          </div>
        ) : null}
      </div>
    </details>
  )
}

function MessageCard({ record, bodies, onFetchBody }: { record: TranscriptRecord } & BodyLookup) {
  const thinking = record.blocks.filter((block) => block.type === "thinking")
  const texts = record.blocks.filter((block) => block.type === "text")
  const images = record.blocks.filter((block) => block.type === "image")
  const toolResults = record.blocks.filter((block) => block.type === "toolResult")
  const tone = recordTone(record)
  const role = record.role ?? "custom"

  if (tone === "error") {
    return (
      <article className="error-entry" role="status" data-tone="error" data-role={role}>
        <span aria-hidden="true">⚠</span>
        <div className="msg-body" style={{ flex: 1 }}>
          <strong>{ROLE_LABEL[role] ?? role} error</strong>
          <TextList blocks={texts} />
          {toolResults.map((block, index) =>
            block.type === "toolResult" ? (
              <ToolResultCard
                key={index}
                block={block}
                entryId={record.entryId}
                bodies={bodies}
                onFetchBody={onFetchBody}
              />
            ) : null,
          )}
        </div>
      </article>
    )
  }

  if (role === "toolResult" && thinking.length === 0 && texts.length === 0 && images.length === 0 && toolResults.length > 0) {
    return (
      <>
        {toolResults.map((block, index) =>
          block.type === "toolResult" ? (
            <ToolResultCard
              key={index}
              block={block}
              entryId={record.entryId}
              bodies={bodies}
              onFetchBody={onFetchBody}
            />
          ) : null,
        )}
      </>
    )
  }

  const cardClass = role === "user" ? "msg-card msg-user" : "msg-card"

  return (
    <article className={cardClass} data-tone={tone} data-role={role}>
      <div className="msg-header">
        <span className="msg-role">
          {ROLE_LABEL[role] ?? role}
          {record.origin ? (
            <span className={`origin-tag ${record.origin}`} data-origin={record.origin}>
              from {record.origin}
            </span>
          ) : null}
        </span>
        {record.entryId ? <span className="mono">{record.entryId}</span> : null}
      </div>

      {thinking.map((block, index) =>
        block.type === "thinking" ? (
          <ThinkingDisclosure
            key={index}
            text={block.thinking}
            truncated={block.truncated}
            entryId={record.entryId}
            bodies={bodies}
            onFetchBody={onFetchBody}
          />
        ) : null,
      )}

      {texts.length > 0 ? (
        <div className="msg-body">
          <TextList blocks={texts} />
        </div>
      ) : null}

      {images.map((block, index) =>
        block.type === "image" ? (
          <ImageCard key={index} block={block} bodies={bodies} onFetchBody={onFetchBody} />
        ) : null,
      )}

      {toolResults.map((block, index) =>
        block.type === "toolResult" ? (
          <ToolResultCard
            key={index}
            block={block}
            entryId={record.entryId}
            bodies={bodies}
            onFetchBody={onFetchBody}
          />
        ) : null,
      )}
    </article>
  )
}

function ToolCard({ item }: { item: Extract<TranscriptItem, { kind: "tool" }> }) {
  const summary = toolSummary(item.args)

  return (
    <details className="disclosure-block tool-card" data-status={item.status}>
      <summary>
        <span className="disclosure-summary-left">
          <span className="disclosure-chevron" aria-hidden="true">
            ▸
          </span>
          <span className="mono tool-name">{item.name}</span>
          {summary ? <span className="mono tool-summary">{summary}</span> : null}
        </span>
        <span className="tool-status" data-status={item.status}>
          {item.status === "running" ? "running…" : item.status === "error" ? "✗ failed" : "✓ done"}
          {typeof item.durationMs === "number" ? ` · ${item.durationMs} ms` : ""}
        </span>
      </summary>
      <div className="disclosure-body">
        <pre role="region" aria-label={`${item.name} output`} tabIndex={0}>
          <code>{item.output.length > 0 ? item.output : "no output yet"}</code>
        </pre>
      </div>
    </details>
  )
}

function CompactionNotice({ item }: { item: Extract<TranscriptItem, { kind: "compaction" }> }) {
  const failed = item.aborted || typeof item.errorMessage === "string"
  const title =
    item.phase === "start"
      ? "Compacting the conversation…"
      : item.aborted
        ? "Compaction cancelled"
        : "Conversation compacted"

  return (
    <p className="compaction-notice" data-tone={failed ? "error" : "info"}>
      <strong>{title}</strong>
      <span className="compaction-reason">{item.reason}</span>
      {item.errorMessage ? <span>{item.errorMessage}</span> : null}
      {item.willRetry ? <span>· the turn is retried</span> : null}
    </p>
  )
}

function StreamingCard({ stream }: { stream: StreamingTurn }) {
  return (
    <article className="msg-card" data-role="assistant" data-streaming="true">
      <div className="msg-header">
        <span className="msg-role">Assistant</span>
        <span className="mono">streaming</span>
      </div>
      {stream.thinking.length > 0 ? <ThinkingDisclosure text={stream.thinking} truncated={false} /> : null}
      {stream.text.length > 0 ? (
        <div className="msg-body">
          <RichText text={stream.text} streamingCaret />
        </div>
      ) : null}
    </article>
  )
}

function Item({ item, bodies, onFetchBody }: { item: TranscriptItem } & BodyLookup) {
  if (item.kind === "message") return <MessageCard record={item.record} bodies={bodies} onFetchBody={onFetchBody} />
  if (item.kind === "tool") return <ToolCard item={item} />
  return <CompactionNotice item={item} />
}

function SessionMenuPopover({
  onCommand,
  disabled,
}: {
  onCommand(action: LifecycleAction): void
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  return (
    <div className="header-popover-anchor" ref={containerRef}>
      <button
        type="button"
        className="btn"
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        Session ▾
      </button>
      {open ? (
        <div className="header-popover header-popover-menu" role="menu" aria-label="Session lifecycle actions">
          <LifecycleCommands
            onCommand={(action) => {
              setOpen(false)
              onCommand(action)
            }}
          />
        </div>
      ) : null}
    </div>
  )
}

export interface TranscriptPaneProps {
  instance: InstanceView
  machineName?: string
  transcript: TranscriptState
  onClose(): void
  mobileTreeOpen?: boolean
  onOpenMobileTree?(): void
  /** Omitted by the static render tests; the app always supplies both. */
  onPrompt?(action: ComposerAction, text: string): void
  onAbort?(): void
  composerNotice?: ComposerNotice
  composerPrefill?: { id: number; text: string } | undefined
  /** The instance's bounded command/model/thinking lists, for `/`. */
  completion?: InstanceCompletion
  /** The answer to the current `@` query, if one is open. */
  fileCompletion?: FileCompletion
  /** Ask the machine to walk its cwd for one `@` prefix. */
  onQueryFiles?(prefix: string): void
  /** Page the next slab of older history in. */
  onLoadOlder?(): void
  /** Fetch a capped body by entry id. */
  onFetchBody?(entryId: string, part: HistoryBlobPart): void
  /** Run one of the seven lifecycle commands against this instance. */
  onCommand?(action: LifecycleAction): void
  /** Header controls popover (model/thinking/theme/info) rendered in `.ws-header-right`. */
  headerControls?: ReactNode
  /** Open interaction cards docked directly above the composer in `#bottom-stack`. */
  interactionDock?: ReactNode
}

export function TranscriptPane({
  instance,
  machineName,
  transcript,
  onClose,
  mobileTreeOpen = false,
  onOpenMobileTree,
  onPrompt,
  onAbort,
  composerNotice,
  composerPrefill,
  completion,
  fileCompletion,
  onQueryFiles,
  onLoadOlder,
  onFetchBody,
  onCommand,
  headerControls,
  interactionDock,
}: TranscriptPaneProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const previous = useRef<{ firstId?: string; lastId?: string; scrollHeight: number; scrollTop: number }>({
    scrollHeight: 0,
    scrollTop: 0,
  })

  const history = transcript.history
  const empty = transcript.items.length === 0 && !transcript.streaming
  const running = transcript.run === "running"
  const stale = instance.state !== "live"

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return

    const firstId = transcript.items[0]?.id
    const lastId = transcript.items[transcript.items.length - 1]?.id
    const anchor = previous.current

    if (anchor.firstId !== undefined && firstId !== anchor.firstId) {
      const addedAbove = element.scrollHeight - (anchor.scrollHeight - anchor.scrollTop)
      element.scrollTop = Math.max(0, addedAbove)
    } else if (stickToBottom.current && (lastId !== anchor.lastId || transcript.streaming)) {
      element.scrollTop = element.scrollHeight
    }

    previous.current = { firstId, lastId, scrollHeight: element.scrollHeight, scrollTop: element.scrollTop }
  }, [transcript.items, transcript.streaming])

  const onScroll = () => {
    const element = scrollRef.current
    if (!element) return

    const fromBottom = element.scrollHeight - element.scrollTop - element.clientHeight
    stickToBottom.current = fromBottom < EDGE_PX

    if (element.scrollTop < EDGE_PX && history?.hasOlder && !history.loading) onLoadOlder?.()
  }

  const pillLabel = stale ? "Stale · read-only" : running ? "Live · Running" : "Live"
  const pillClass = stale ? "pill stale" : "pill live"

  return (
    <section className="pane" aria-label={`Transcript of ${instance.name}`}>
      <header className="ws-header">
        <div className="ws-header-left">
          <button
            type="button"
            className="mobile-tree-btn"
            aria-label="Open instance tree"
            aria-expanded={mobileTreeOpen}
            onClick={onOpenMobileTree ?? onClose}
          >
            ☰
          </button>
          <div className="ws-breadcrumb">
            <div className="ws-title-row">
              <span className={`status-dot ${instance.state}`} aria-hidden="true" />
              <h1 className="ws-instance-title">{instance.name}</h1>
              <span className={pillClass}>{pillLabel}</span>
            </div>
            <div className="ws-path-sub">
              {machineName ? `${machineName} · ` : ""}
              {instance.cwd.label}
              {transcript.thinkingLevel ? ` · thinking ${transcript.thinkingLevel}` : ""}
            </div>
          </div>
        </div>

        <div className="ws-header-right">
          {instance.model ? (
            <span className="pill neutral mono ws-model-chip">
              {instance.model}
              {transcript.thinkingLevel ? ` · ${transcript.thinkingLevel}` : ""}
            </span>
          ) : null}
          {headerControls}
          {onCommand ? <SessionMenuPopover onCommand={onCommand} disabled={stale} /> : null}
          {onCommand ? (
            <button
              type="button"
              className="btn danger-soft"
              disabled={stale}
              onClick={() => onCommand("quit")}
            >
              Quit pi
            </button>
          ) : null}
        </div>
      </header>

      {stale ? (
        <div className="state-banner stale" role="status">
          <span>
            <strong>Stale · read-only</strong> — Heartbeats stopped. Commands disabled until the terminal reconnects.
          </span>
          <span className="pill stale">Read-only</span>
        </div>
      ) : null}

      <div className="transcript-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="transcript-inner">
          {history?.hasOlder ? (
            <button
              type="button"
              className="history-pager"
              onClick={onLoadOlder}
              disabled={history.loading}
            >
              {history.loading ? "Loading earlier messages…" : "↑ Load earlier messages"}
            </button>
          ) : null}

          {history?.notice ? (
            <p className="history-notice" data-tone="error" role="status">
              {history.notice}
            </p>
          ) : null}

          {history && !history.complete && !history.notice ? (
            <p className="history-notice" data-tone="info" role="status">
              This is the tail of the conversation; earlier messages are fetched as you scroll up.
            </p>
          ) : null}

          {empty ? (
            <p className="transcript-empty">
              Waiting for the first message. Type in the terminal and it appears here.
            </p>
          ) : null}

          {transcript.items.map((item) => (
            <Item key={item.id} item={item} bodies={transcript.bodies} onFetchBody={onFetchBody} />
          ))}
          {transcript.streaming ? <StreamingCard stream={transcript.streaming} /> : null}
        </div>
      </div>

      {interactionDock || onPrompt ? (
        <div id="bottom-stack">
          {interactionDock}
          {onPrompt ? (
            <Composer
              actions={composerActions(running)}
              streaming={running}
              queue={transcript.queue}
              disabled={stale}
              modelLabel={instance.model ?? undefined}
              thinkingLevel={transcript.thinkingLevel}
              cwdLabel={instance.cwd.label}
              {...(composerNotice ? { notice: composerNotice } : {})}
              {...(composerPrefill ? { prefill: composerPrefill } : {})}
              {...(completion ? { completion } : {})}
              {...(fileCompletion ? { fileCompletion } : {})}
              {...(onQueryFiles ? { onQueryFiles } : {})}
              onSend={onPrompt}
              onAbort={onAbort ?? (() => {})}
            />
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
