import { describe, expect, test } from "bun:test"
import type { InstanceView, TranscriptRecord } from "@piswitch/protocol"
import { renderToStaticMarkup } from "react-dom/server"
import { TranscriptPane } from "../src/TranscriptPane"
import { bodyKey, emptyTranscript, type TranscriptState } from "../src/transcript"

const instance: InstanceView = {
  instanceId: "instance-1",
  name: "refactor-wire",
  model: "anthropic/claude",
  cwd: { path: "/home/dev/project", label: "~/project" },
  state: "live",
  hasPendingInteraction: false,
  seq: 3,
}

const assistantRecord: TranscriptRecord = {
  kind: "message",
  role: "assistant",
  at: 1,
  blocks: [
    { type: "thinking", thinking: "The chunking path is wired.", truncated: true },
    { type: "text", text: "Fourteen wire tests pass." },
  ],
}

function render(transcript: TranscriptState, view: InstanceView = instance): string {
  return renderToStaticMarkup(
    <TranscriptPane
      instance={view}
      transcript={transcript}
      onClose={() => {}}
      onLoadOlder={() => {}}
      onFetchBody={() => {}}
    />,
  )
}

const history = {
  sessionId: "session-1",
  leafId: "entry-3",
  entryCount: 9,
  complete: false,
  oldestEntryId: "entry-1",
  hasOlder: true,
  loading: false,
}

describe("the transcript renders what the wire carries", () => {
  test("streaming text, collapsed thinking, a tool call, an image and an error are all distinct", () => {
    const html = render({
      run: "running",
      thinkingLevel: "high",
      streaming: { text: "Reading the file", thinking: "Which file first?" },
      items: [
        { id: "1", kind: "message", record: assistantRecord },
        {
          id: "2",
          kind: "tool",
          toolCallId: "call-1",
          name: "bash",
          args: { command: "bun test" },
          status: "error",
          output: "1 failing",
          durationMs: 312,
        },
        {
          id: "3",
          kind: "message",
          record: {
            kind: "message",
            role: "user",
            at: 2,
            blocks: [
              { type: "text", text: "what does this look like?" },
              { type: "image", ref: "entry-3", mimeType: "image/png" },
            ],
          },
        },
        {
          id: "4",
          kind: "message",
          record: {
            kind: "message",
            role: "assistant",
            at: 3,
            meta: { stopReason: "error" },
            blocks: [{ type: "text", text: "upstream 529" }],
          },
        },
        { id: "5", kind: "compaction", phase: "end", reason: "threshold", aborted: false, willRetry: false },
      ],
    })

    // Thinking is a disclosure and starts collapsed: no `open` on the element.
    expect(html).toContain('class="disclosure-block thinking-block"')
    expect(html).not.toContain("<details class=\"disclosure-block thinking-block\" open")

    // A tool call shows its status and expands to its output.
    expect(html).toContain('class="tool-status" data-status="error"')
    expect(html).toContain("bun test")
    expect(html).toContain("1 failing")

    // The image is its own card, and the full body is deferred, not inline.
    expect(html).toContain('class="image-entry"')
    expect(html).toContain("image/png")

    // An error turn is painted as an error, and the compaction is a notice.
    expect(html).toContain('data-tone="error"')
    expect(html).toContain('class="compaction-notice" data-tone="info"')

    // Streaming text and the run indicator.
    expect(html).toContain("Reading the file")
    expect(html).toContain("streaming-caret")
    expect(html).toContain("Running")
    expect(html).toContain("thinking high")
  })

  test("an instance with nothing yet says what to do", () => {
    expect(render(emptyTranscript)).toContain("Waiting for the first message")
  })
})

describe("origin in the transcript", () => {
  test("a message sent from the web keeps its badge", () => {
    const html = render({
      items: [
        {
          id: "1",
          kind: "message",
          record: {
            kind: "message",
            role: "user",
            at: 1,
            origin: "web",
            blocks: [{ type: "text", text: "sent from the browser" }],
          },
        },
      ],
      run: "idle",
      queue: { steering: [], followUp: [] },
    })
    expect(html).toContain('data-origin="web"')
    expect(html).toContain("sent from the browser")
  })
})

describe("history in the pane", () => {
  test("a tail of the conversation says so and offers the page behind it", () => {
    const html = render({ ...emptyTranscript, history })
    expect(html).toContain("tail of the conversation")
    expect(html).toContain("Load earlier messages")
  })

  test("a complete snapshot asks for nothing older", () => {
    const html = render({ ...emptyTranscript, history: { ...history, complete: true, hasOlder: false } })
    expect(html).not.toContain("Load earlier messages")
    expect(html).not.toContain("tail of the conversation")
  })

  test("a page in flight says it is loading instead of silently doing nothing", () => {
    expect(render({ ...emptyTranscript, history: { ...history, loading: true } })).toContain(
      "Loading earlier messages",
    )
  })

  test("when continuity cannot be proven the reader is told why", () => {
    const html = render({
      ...emptyTranscript,
      history: { ...history, notice: "Earlier messages could not be loaded: the session has moved on." },
    })
    expect(html).toContain('class="history-notice" data-tone="error"')
    expect(html).toContain("moved on")
  })

  test("a capped tool result offers its full body, and shows it once it arrives", () => {
    const record: TranscriptRecord = {
      entryId: "entry-5",
      kind: "message",
      role: "toolResult",
      toolName: "bash",
      at: 1,
      blocks: [
        { type: "toolResult", toolCallId: "call-1", toolName: "bash", text: "head of it", isError: false, truncated: true },
      ],
    }
    const capped = render({ ...emptyTranscript, items: [{ id: "entry-5", kind: "message", record }] })
    expect(capped).toContain("Load full output")

    const expanded = render({
      ...emptyTranscript,
      items: [{ id: "entry-5", kind: "message", record }],
      bodies: { [bodyKey("entry-5", "toolResult")]: { state: "ready", text: "the rest of it" } },
    })
    expect(expanded).toContain("the rest of it")
    expect(expanded).not.toContain("Load full output")
  })

  test("image bytes are rendered when they arrive, not before", () => {
    const record: TranscriptRecord = {
      entryId: "entry-6",
      kind: "message",
      role: "user",
      at: 1,
      blocks: [{ type: "image", ref: "entry-6", mimeType: "image/png" }],
    }
    expect(render({ ...emptyTranscript, items: [{ id: "entry-6", kind: "message", record }] })).toContain(
      "Load full image",
    )

    const loaded = render({
      ...emptyTranscript,
      items: [{ id: "entry-6", kind: "message", record }],
      bodies: {
        [bodyKey("entry-6", "image")]: { state: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
      },
    })
    expect(loaded).toContain("data:image/png;base64,iVBORw0KGgo=")
  })

  test("a stale instance stays readable but its composer is disabled, with the reason", () => {
    const html = renderToStaticMarkup(
      <TranscriptPane
        instance={{ ...instance, state: "stale" }}
        transcript={{ ...emptyTranscript, items: [{ id: "entry-1", kind: "message", record: assistantRecord }] }}
        onClose={() => {}}
        onPrompt={() => {}}
      />,
    )

    expect(html).toContain("Stale · read-only")
    expect(html).toContain("Fourteen wire tests pass.")
    expect(html).toContain("read-only while stale")
    expect(html).toMatch(/<textarea[^>]*disabled/)
  })
})
