import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { TreeRail } from "../src/TreeRail"
import type { TreeState } from "../src/tree"

const sampleTree: TreeState = {
  seq: 4,
  machines: [
    {
      machine: { id: "m1", name: "macbook-pro" },
      cwds: [
        {
          cwd: { path: "/home/dev/pi-switch", label: "~/pi-switch" },
          instances: [
            {
              instanceId: "inst-1",
              name: "refactor-wire",
              model: "claude-sonnet-4",
              cwd: { path: "/home/dev/pi-switch", label: "~/pi-switch" },
              state: "live",
              hasPendingInteraction: true,
              seq: 4,
            },
            {
              instanceId: "inst-2",
              name: "auth-refactor",
              model: "gpt-5.2",
              cwd: { path: "/home/dev/pi-switch", label: "~/pi-switch" },
              state: "stale",
              hasPendingInteraction: false,
              seq: 3,
            },
          ],
        },
      ],
    },
  ],
}

describe("TreeRail", () => {
  test("renders machine -> cwd -> instance hierarchy with live, stale, and question badges", () => {
    const html = renderToStaticMarkup(
      <TreeRail
        tree={sampleTree}
        selectedId="inst-1"
        connection="open"
        mobileOpen={false}
        onSelect={() => {}}
        onCloseMobile={() => {}}
      />,
    )

    expect(html).toContain("macbook-pro")
    expect(html).toContain("1 live · 1 stale")
    expect(html).toContain("~/pi-switch")
    expect(html).toContain("refactor-wire")
    expect(html).toContain("auth-refactor")
    expect(html).toContain('aria-current="true"')
    expect(html).toContain("Question")
    expect(html).toContain("Stale")
    expect(html).toContain("Connected")
  })

  test("renders mobile drawer modal attributes when mobileOpen is true", () => {
    const html = renderToStaticMarkup(
      <TreeRail
        tree={sampleTree}
        selectedId={undefined}
        connection="connecting"
        mobileOpen={true}
        onSelect={() => {}}
        onCloseMobile={() => {}}
      />,
    )

    expect(html).toContain("is-mobile-open")
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain("Connecting…")
  })
})
