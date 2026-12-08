import { describe, expect, test } from "bun:test"
import type { InstanceView } from "@piswitch/protocol"
import { renderToStaticMarkup } from "react-dom/server"
import { LifecycleCommands, LifecycleSheet } from "../src/LifecycleView"
import { pickerFilled, pickerFailed, sheetOpened, type LifecycleSheet as Sheet } from "../src/lifecycle"

const instance: InstanceView = {
  instanceId: "instance-1",
  name: "refactor-wire",
  model: "anthropic/claude",
  cwd: { path: "/home/dev/project", label: "~/project" },
  state: "live",
  hasPendingInteraction: false,
  seq: 3,
}

function renderSheet(sheet: Sheet): string {
  return renderToStaticMarkup(
    <LifecycleSheet sheet={sheet} instance={instance} onConfirm={() => {}} onPick={() => {}} onCancel={() => {}} />,
  )
}

const sessionOptions = [
  { id: "/sessions/one.jsonl", label: "Make the frames flat", detail: "12 messages · 2023-11-14 22:13", depth: 0 },
  { id: "/sessions/two.jsonl", label: "refactor-wire", detail: "3 messages · 2023-11-15 09:02", depth: 0 },
]

describe("the command row", () => {
  const html = renderToStaticMarkup(<LifecycleCommands onCommand={() => {}} />)

  test("all seven commands are one click away, spelled as in the terminal", () => {
    for (const name of ["/new", "/resume", "/tree", "/fork", "/clone", "/reload", "/quit"]) {
      expect(html).toContain(name)
    }
    expect(html.match(/data-action=/g)?.length).toBe(7)
  })

  test("quit is drawn as the destroying one", () => {
    expect(html).toContain('data-action="quit" data-tone="danger"')
  })
})

describe("the confirmation sheet", () => {
  test("it names the instance and the consequence, and offers both answers", () => {
    const html = renderSheet(sheetOpened("quit"))

    expect(html).toContain("<dialog")
    expect(html).toContain('aria-labelledby="confirm-dialog-title"')
    expect(html).toContain("End the terminal pi?")
    expect(html).toContain("pi process")
    expect(html).toContain("refactor-wire")
    expect(html).toContain("~/project")
    expect(html).toContain("Quit pi")
    expect(html).toContain("Cancel")
  })

  test("a closed sheet draws nothing", () => {
    expect(renderSheet({ step: "closed" })).toBe("")
  })
})

describe("the pickers", () => {
  test("a picker waiting on the machine says so", () => {
    const html = renderSheet(sheetOpened("resume"))
    expect(html).toContain("Resume a session")
    expect(html).toContain("Asking the machine")
  })

  test("a filled picker shows every choice and keeps the branch indent", () => {
    const html = renderSheet(pickerFilled(sheetOpened("resume"), sessionOptions))

    expect(html).toContain("Make the frames flat")
    expect(html).toContain("refactor-wire")
    expect(html).toContain('data-depth="0"')
    expect(html).toContain("12 messages")
    expect(html).toContain("Cancel")
  })

  test("an empty picker says there is nothing to pick", () => {
    expect(renderSheet(pickerFilled(sheetOpened("resume"), []))).toContain("No sessions on this machine")
    expect(renderSheet(pickerFilled(sheetOpened("fork"), []))).toContain("No messages to branch from")
  })

  test("a picker that got no answer says why, and still lets the reader out", () => {
    const html = renderSheet(pickerFailed(sheetOpened("tree"), "The machine did not answer."))
    expect(html).toContain("The machine did not answer.")
    expect(html).toContain("Cancel")
  })

  test("each picker says which move it is for, and clone confirms instead", () => {
    expect(renderSheet(sheetOpened("tree"))).toContain("Move within the session tree")
    expect(renderSheet(sheetOpened("fork"))).toContain("Fork from a message")
    const cloneHtml = renderSheet(sheetOpened("clone"))
    expect(cloneHtml).toContain("Clone this session?")
    expect(cloneHtml).toContain("Clone session")
  })
})
