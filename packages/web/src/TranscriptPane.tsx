import type { HistoryBlobPart, InstanceView, RecordBlock, TranscriptRecord } from "@piswitch/protocol"
import { useLayoutEffect, useRef } from "react"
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
  user: "You",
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

function TextList({ blocks }: { blocks: RecordBlock[] }) {
  return (
    <>
      {blocks.map((block, index) =>
        block.type === "text" ? (
          <p key={index} className="msg-text">
            {block.text}
          </p>
        ) : null,
      )}
    </>
  )
}

/**
 * The one affordance for a body the projection capped: fetch it by entry id
 * when a person asks for it, and say what happened when it cannot be fetched.
 */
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
  if (!entryId) return <p className="cap-note">The full body is not addressable.</p>
  if (body?.state === "loading") return <p className="cap-note">Loading {label}…</p>
  if (body?.state === "missing") return <p className="cap-note">The {label} is no longer on the terminal.</p>
  if (body?.state === "ready" || body?.state === "image") return null

  return (
    <button
      type="button"
      className="body-button"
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
          {truncated && full === undefined ? <span className="muted">· capped</span> : null}
        </span>
      </summary>
      <div className="disclosure-body">
        <p className="thinking-copy">{full ?? text}</p>
        {truncated ? (
          <BodyControl
            entryId={entryId}
            part="thinking"
            body={body}
            onFetchBody={onFetchBody}
            label="thinking"
          />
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
          {block.isError ? "failed" : "done"}
        </span>
      </summary>
      <div className="disclosure-body">
        <pre role="region" aria-label={`${block.toolName} output`} tabIndex={0}>
          <code>{full ?? block.text}</code>
        </pre>
        {block.truncated ? (
          <BodyControl
            entryId={entryId}
            part="toolResult"
            body={body}
            onFetchBody={onFetchBody}
            label="output"
          />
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

  return (
    <article className="msg-card" data-tone={tone} data-role={record.role ?? "custom"}>
      <div className="msg-header">
        <span className="msg-role">{ROLE_LABEL[record.role ?? "custom"] ?? record.role}</span>
        {record.origin ? <span className="origin-tag" data-origin={record.origin}>{record.origin}</span> : null}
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

      <div className="msg-body">
        <TextList blocks={texts} />
      </div>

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
          {item.status === "running" ? "running…" : item.status === "error" ? "failed" : "done"}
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
        <span className="muted">streaming</span>
      </div>
      {stream.thinking.length > 0 ? <ThinkingDisclosure text={stream.thinking} truncated={false} /> : null}
      {stream.text.length > 0 ? (
        <div className="msg-body">
          <p className="msg-text">
            {stream.text}
            <span className="streaming-caret" aria-hidden="true" />
          </p>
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

export interface TranscriptPaneProps {
  instance: InstanceView
  transcript: TranscriptState
  onClose(): void
  /** Omitted by the static render tests; the app always supplies both. */
  onPrompt?(action: ComposerAction, text: string): void
  onAbort?(): void
  composerNotice?: ComposerNotice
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
}

/** The transcript is a bounded scrollport with a floor: #12's layout rules. */
export function TranscriptPane({
  instance,
  transcript,
  onClose,
  onPrompt,
  onAbort,
  composerNotice,
  completion,
  fileCompletion,
  onQueryFiles,
  onLoadOlder,
  onFetchBody,
  onCommand,
}: TranscriptPaneProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const previous = useRef<{ firstId?: string; lastId?: string; scrollHeight: number; scrollTop: number }>({
    scrollHeight: 0,
    scrollTop: 0,
  })

  const history = transcript.history
  const empty = transcript.items.length === 0 && !transcript.streaming

  // A page lands above what is drawn: hold the reader's place instead of
  // jumping, and follow the tail only while they are at the bottom of it.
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

  return (
    <section className="pane" aria-label={`Transcript of ${instance.name}`}>
      <header className="pane-header">
        <button type="button" className="back-button" onClick={onClose}>
          ← Instances
        </button>
        <div>
          <h2 className="pane-title">{instance.name}</h2>
          <p className="pane-meta">
            <span className="mono">{instance.cwd.label}</span>
            <span className="state-badge" data-state={instance.state}>
              <span className="state-mark" aria-hidden="true" />
              {instance.state === "live" ? "Live" : "Stale · read-only"}
            </span>
            {transcript.thinkingLevel ? <span>thinking {transcript.thinkingLevel}</span> : null}
            {transcript.run === "running" ? <span className="run-badge">Running</span> : null}
          </p>
        </div>
        {onCommand ? <LifecycleCommands onCommand={onCommand} /> : null}
      </header>

      <div className="transcript" ref={scrollRef} onScroll={onScroll}>
        <div className="transcript-inner">
          {history?.hasOlder ? (
            <div className="history-more">
              <button type="button" className="body-button" onClick={onLoadOlder} disabled={history.loading}>
                {history.loading ? "Loading earlier messages…" : "Load earlier messages"}
              </button>
            </div>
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

      {onPrompt ? (
        <Composer
          actions={composerActions(transcript.run === "running")}
          streaming={transcript.run === "running"}
          queue={transcript.queue}
          disabled={instance.state !== "live"}
          {...(composerNotice ? { notice: composerNotice } : {})}
          {...(completion ? { completion } : {})}
          {...(fileCompletion ? { fileCompletion } : {})}
          {...(onQueryFiles ? { onQueryFiles } : {})}
          onSend={onPrompt}
          onAbort={onAbort ?? (() => {})}
        />
      ) : null}
    </section>
  )
}
