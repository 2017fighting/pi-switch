/**
 * The web build when it is inside the executable rather than next to it.
 *
 * `bun run build:binary` embeds `packages/web/dist` with `--asset`, and Bun
 * exposes what it embedded as `Bun.embeddedFiles`. The embedded names carry the
 * directory the asset was built from (`dist/index.html`), which is a build
 * detail this server should not depend on: the index page is the anchor, and
 * everything is resolved relative to the directory holding it.
 */
export interface WebAssets {
  /** The SPA a compiled binary carries: `index.html` exists, so nothing falls back to disk. */
  readonly index: Blob
  /** One file by its path inside the web build (`assets/app.js`), or undefined. */
  get(relative: string): Blob | undefined
}

/** A Blob as Bun embeds it: the path comes with the bytes. */
export interface EmbeddedFile extends Blob {
  readonly name?: string
}

/** Where `index.html` sits inside an embedded path: the root that anchors the build. */
function rootOf(name: string): string | undefined {
  const normalized = name.replace(/\\/g, "/")
  if (normalized === "index.html") return ""
  return normalized.endsWith("/index.html") ? normalized.slice(0, -"/index.html".length) : undefined
}

/**
 * Index an embedded web build. Undefined when there is no `index.html` among the
 * files, which is what a dev build with no `--asset` looks like: the caller then
 * serves the SPA from disk.
 */
export function indexEmbeddedWeb(files: readonly EmbeddedFile[]): WebAssets | undefined {
  const named = files.flatMap((file) => (file.name ? [{ name: file.name, blob: file as Blob }] : []))
  const anchor = named.find((file) => rootOf(file.name) !== undefined)
  if (!anchor) return undefined

  const root = rootOf(anchor.name)
  if (root === undefined) return undefined

  const byPath = new Map<string, Blob>()
  for (const file of named) {
    const normalized = file.name.replace(/\\/g, "/")
    const relative =
      root === ""
        ? normalized
        : normalized.startsWith(`${root}/`)
          ? normalized.slice(root.length + 1)
          : undefined
    if (relative) byPath.set(relative, file.blob)
  }

  const index = byPath.get("index.html")
  if (!index) return undefined
  return { index, get: (relative) => byPath.get(relative) }
}

/** The assets this process was compiled with, or undefined in a normal `bun run`. */
export function embeddedWebAssets(files: readonly EmbeddedFile[] | undefined): WebAssets | undefined {
  return files && files.length > 0 ? indexEmbeddedWeb(files) : undefined
}
