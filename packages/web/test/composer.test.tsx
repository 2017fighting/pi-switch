import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { Composer } from "../src/ComposerView"
import { composerActions } from "../src/composer"

const noQueue = { steering: [], followUp: [] }

function renderComposer(streaming: boolean, queue = noQueue): string {
  return renderToStaticMarkup(
    <Composer
      actions={composerActions(streaming)}
      streaming={streaming}
      queue={queue}
      onSend={() => {}}
      onAbort={() => {}}
    />,
  )
}

describe("the composer", () => {
  test("idle: one Send action and a disabled abort", () => {
    const html = renderComposer(false)
    expect(html).toContain(">Send<")
    expect(html).not.toContain(">Steer<")
    expect(html).not.toContain("Queue follow-up")
    expect(html).toContain('class="composer-abort"')
    expect(html).toContain("disabled")
  })

  test("streaming: steer and queue follow-up, with a live abort", () => {
    const html = renderComposer(true)
    expect(html).toContain(">Steer<")
    expect(html).toContain(">Queue follow-up<")
    expect(html).not.toContain(">Send<")
    expect(html).toContain(">Abort<")
  })

  test("the live queue is visible while it holds messages", () => {
    const html = renderComposer(true, { steering: ["left a bit"], followUp: ["then this"] })
    expect(html).toContain("Steering: left a bit")
    expect(html).toContain("Follow-up: then this")
  })

  test("a disposition is announced", () => {
    const html = renderToStaticMarkup(
      <Composer
        actions={composerActions(false)}
        streaming={false}
        queue={noQueue}
        notice={{ tone: "info", text: "Queued" }}
        onSend={() => {}}
        onAbort={() => {}}
      />,
    )
    expect(html).toContain('class="composer-notice"')
    expect(html).toContain("Queued")
  })

  test("a stale instance cannot send", () => {
    const html = renderToStaticMarkup(
      <Composer
        actions={composerActions(false)}
        streaming={false}
        queue={noQueue}
        disabled
        onSend={() => {}}
        onAbort={() => {}}
      />,
    )
    expect(html).toContain("disabled")
    expect(html).toContain("read-only while stale")
  })
})
