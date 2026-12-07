import type { InstanceView, RecordBlock, TranscriptRecord } from "@piswitch/protocol"
import { useEffect, useRef } from "react"
import { Composer, type ComposerNotice } from "./ComposerView"
import { composerActions, type ComposerAction } from "./composer"
import { toolSummary, type StreamingTurn, type TranscriptItem, type TranscriptState } from "./transcript"

const ROLE_LABEL: Record<string, string> = {
  user: "You",
  assistant: "Assistant",
  custom: "Message",
  toolResult: "Tool result",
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

function ThinkingDisclosure({ text, truncated }: { text: string; truncated: boolean }) {
  return (
    <details className="disclosure-block thinking-block">
      <summary>
        <span className="disclosure-summary-left">
          <span className="disclosure-chevron" aria-hidden="true">
            ▸
          </span>
          <strong>Thinking</strong>
          {truncated ? <span className="muted">· capped, full body on demand</span> : null}
        </span>
      </summary>
      <div className="disclosure-body">
        <p className="thinking-copy">{text}</p>
      </div>
    </details>
  )
}

function ImageCard({ block }: { block: Extract<RecordBlock, { type: "image" }> }) {
  return (
    <figure className="image-entry">
      <div className="image-placeholder" aria-hidden="true">
        ▣
      </div>
      <figcaption>
        <span className="mono">{block.mimeType || "image"}</span>
        <span>full body on demand</span>
      </figcaption>
    </figure>
  )
}

function ToolResultCard({ block }: { block: Extract<RecordBlock, { type: "toolResult" }> }) {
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
          <code>{block.text}</code>
        </pre>
        {block.truncated ? <p className="cap-note">Output capped; the full body is fetched on demand.</p> : null}
      </div>
    </details>
  )
}

function MessageCard({ record }: { record: TranscriptRecord }) {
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
          <ThinkingDisclosure key={index} text={block.thinking} truncated={block.truncated} />
        ) : null,
      )}

      <div className="msg-body">
        <TextList blocks={texts} />
      </div>

      {images.map((block, index) =>
        block.type === "image" ? <ImageCard key={index} block={block} /> : null,
      )}

      {toolResults.map((block, index) =>
        block.type === "toolResult" ? <ToolResultCard key={index} block={block} /> : null,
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

function Item({ item }: { item: TranscriptItem }) {
  if (item.kind === "message") return <MessageCard record={item.record} />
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
}

/** The transcript is a bounded scrollport with a floor: #12's layout rules. */
export function TranscriptPane({
  instance,
  transcript,
  onClose,
  onPrompt,
  onAbort,
  composerNotice,
}: TranscriptPaneProps) {
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = scrollRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [transcript.items.length, transcript.streaming])

  const empty = transcript.items.length === 0 && !transcript.streaming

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
      </header>

      <div className="transcript" ref={scrollRef}>
        <div className="transcript-inner">
          {empty ? (
            <p className="transcript-empty">
              Waiting for the first message. Type in the terminal and it appears here.
            </p>
          ) : null}
          {transcript.items.map((item) => (
            <Item key={item.id} item={item} />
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
          onSend={onPrompt}
          onAbort={onAbort ?? (() => {})}
        />
      ) : null}
    </section>
  )
}
