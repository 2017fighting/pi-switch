/**
 * The terminal's presence line: `pi-switch: 2 web` while at least one browser
 * is attached, and nothing at all when none is. The key is stable so a later
 * update replaces the line instead of stacking beside it, and clearing passes
 * `undefined`, which is what pi's footer treats as "remove this status".
 *
 * No toast: attaching is not news, and a status line is where a person looks
 * for it.
 */
export const PRESENCE_STATUS_KEY = "pi-switch"

export function presenceStatusText(remoteClients: number): string | undefined {
  if (remoteClients <= 0) return undefined
  return `pi-switch: ${remoteClients} web`
}

/** The slice of `ctx.ui` the presence line needs; pi's own UIContext satisfies it. */
export interface StatusSink {
  setStatus(key: string, text: string | undefined): void
}

export function showPresence(ui: StatusSink, remoteClients: number): void {
  ui.setStatus(PRESENCE_STATUS_KEY, presenceStatusText(remoteClients))
}
