import { homedir } from "node:os"
import { sep } from "node:path"
import type { Cwd } from "@piswitch/protocol"

/** The cwd is grouped by its absolute path; the label only shortens `$HOME`. */
export function cwdDescriptor(path: string): Cwd {
  return { path, label: collapseHome(path) }
}

export function collapseHome(path: string): string {
  const home = homedir()
  if (path === home) return "~"
  if (path.startsWith(`${home}${sep}`)) return `~${path.slice(home.length)}`
  return path
}

/** pi's own session name is preferred; this is the fallback from the identity decision. */
export function defaultInstanceName(cwd: string, modelId: string | undefined, now = new Date()): string {
  const hours = String(now.getHours()).padStart(2, "0")
  const minutes = String(now.getMinutes()).padStart(2, "0")
  return `${modelId ?? "pi"} · ${collapseHome(cwd)} · ${hours}:${minutes}`
}
