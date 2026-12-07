import { describe, expect, test } from "bun:test"
import { indexEmbeddedWeb, type EmbeddedFile } from "../src/web-assets"

/** A file as `bun build --compile --asset` embeds it: bytes plus the path they came from. */
function embedded(name: string, type: string, body: string): EmbeddedFile {
  const blob = new Blob([body], { type }) as EmbeddedFile
  Object.defineProperty(blob, "name", { value: name })
  return blob
}

/**
 * What `build:binary` embeds: Vite's `dist/` as one asset directory. The prefix
 * is the directory the build was taken from, not a name the server chose, so the
 * index page is the anchor rather than a hard-coded root.
 */
const BUILT: EmbeddedFile[] = [
  embedded("dist/index.html", "text/html;charset=utf-8", "<!doctype html><title>PiSwitch</title>"),
  embedded("dist/assets/app.js", "text/javascript;charset=utf-8", "console.log('pi-switch')"),
  embedded("dist/assets/app.css", "text/css;charset=utf-8", ".app{}"),
]

describe("the web build inside the executable", () => {
  test("the index anchors the build, so the asset directory's own name does not matter", () => {
    const assets = indexEmbeddedWeb(BUILT)
    expect(assets).toBeDefined()
    expect(assets?.get("assets/app.js")?.type).toContain("text/javascript")
    expect(assets?.get("assets/app.css")?.type).toContain("text/css")
  })

  test("a build compiled from the repository root is indexed the same way", () => {
    const assets = indexEmbeddedWeb([
      embedded("index.html", "text/html", "<!doctype html>"),
      embedded("assets/app.js", "text/javascript", "x"),
    ])
    expect(assets?.index.type).toContain("text/html")
    expect(assets?.get("assets/app.js")).toBeDefined()
  })

  test("no index page means no embedded build: the server falls back to disk", () => {
    expect(indexEmbeddedWeb([embedded("dist/assets/app.js", "text/javascript", "x")])).toBeUndefined()
    expect(indexEmbeddedWeb([])).toBeUndefined()
  })

  test("a file outside the build's root is not served from the embedded map", () => {
    const assets = indexEmbeddedWeb([...BUILT, embedded("elsewhere/secret.txt", "text/plain", "no")])
    expect(assets?.get("elsewhere/secret.txt")).toBeUndefined()
    expect(assets?.get("../dist/index.html")).toBeUndefined()
  })

  test("a blob with no embedded path is ignored rather than guessed at", () => {
    expect(indexEmbeddedWeb([new Blob(["x"], { type: "text/html" })])).toBeUndefined()
  })
})
