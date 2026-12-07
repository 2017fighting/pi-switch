import type { CompletionCommand } from "@piswitch/protocol"

/**
 * pi's inline `/` commands, as the terminal handles them (#6, verified against
 * `interactive-mode.ts` on 1.7.0 and HEAD: 27 in total).
 *
 * This list lives here, not in the browser, because the machine is the only
 * side that knows which of pi's commands it can actually execute: the 18
 * `available` ones are reached through extension API calls (#24 maps each to a
 * web dialog), the 7 unavailable ones are refused with the reason in their
 * description, and the two easter eggs are not offered at all. A built-in pi
 * adds later is simply absent, and the browser refuses what it does not know.
 */
export const BUILTIN_COMMANDS: readonly CompletionCommand[] = [
  { name: "new", kind: "builtin", description: "Start a new session", available: true },
  { name: "model", kind: "builtin", description: "Select model (opens selector UI)", argumentHint: "<provider/model>", available: true },
  { name: "thinking", kind: "builtin", description: "Set thinking level", argumentHint: "<level>", available: true },
  { name: "compact", kind: "builtin", description: "Manually compact the session context", available: true },
  { name: "name", kind: "builtin", description: "Set session display name", available: true },
  { name: "tree", kind: "builtin", description: "Navigate session tree (switch branches)", available: true },
  { name: "resume", kind: "builtin", description: "Resume another session", available: true },
  { name: "fork", kind: "builtin", description: "Create a new fork from a previous user message", available: true },
  { name: "clone", kind: "builtin", description: "Duplicate the current session at the current position", available: true },
  { name: "export", kind: "builtin", description: "Export session as an HTML file the browser downloads", available: true },
  { name: "import", kind: "builtin", description: "Needs a file path and the command context — terminal-only in v1", available: false },
  { name: "settings", kind: "builtin", description: "Open settings menu (the web view is read-only)", available: true },
  { name: "share", kind: "builtin", description: "Posts to a remote service; no extension API — terminal-only", available: false },
  { name: "session", kind: "builtin", description: "Show session info and stats", available: true },
  { name: "changelog", kind: "builtin", description: "Lives in the CLI; no extension API — terminal-only", available: false },
  { name: "reload", kind: "builtin", description: "Reload keybindings, extensions, skills, prompts, themes, and context files", available: true },
  { name: "quit", kind: "builtin", description: "Quit pi", available: true },
  { name: "hotkeys", kind: "builtin", description: "Lives in the CLI; no extension API — terminal-only", available: false },
  { name: "login", kind: "builtin", description: "Interactive provider auth — terminal-only", argumentHint: "<provider>", available: false },
  { name: "logout", kind: "builtin", description: "Interactive provider auth — terminal-only", available: false },
  { name: "trust", kind: "builtin", description: "Project trust is a security decision — terminal-only", available: false },
  { name: "copy", kind: "builtin", description: "Terminal clipboard — terminal-only", available: false },
  { name: "debug", kind: "builtin", description: "Diagnostic dump for a bug report — terminal-only", available: false },
  { name: "bug", kind: "builtin", description: "Opens an external URL — terminal-only", argumentHint: "<description>", available: false },
  { name: "scoped-models", kind: "builtin", description: "Deferred past v1; the terminal still owns it", available: false },
]
