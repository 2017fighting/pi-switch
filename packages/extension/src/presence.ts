/**
 * The terminal's status line entry under key `"pi-switch"`. Keeps both connection
 * state and attached web count in one stable status bar slot below the editor
 * instead of writing raw logs to stderr over the TUI.
 */
export const PRESENCE_STATUS_KEY = "pi-switch"

export type PiSwitchConnectionStatus =
  | { phase: "connecting" }
  | { phase: "connected" }
  | { phase: "reconnecting"; reason?: string }
  | { phase: "error"; reason?: string }
  | { phase: "closed" }

export function presenceStatusText(remoteClients: number): string | undefined {
  if (remoteClients <= 0) return undefined
  return `pi-switch: ${remoteClients} web`
}

export function piSwitchStatusText(
  connection: PiSwitchConnectionStatus,
  remoteClients: number,
): string | undefined {
  switch (connection.phase) {
    case "closed":
      return undefined
    case "connecting":
      return "pi-switch: connecting"
    case "reconnecting":
      return connection.reason
        ? `pi-switch: reconnecting (${connection.reason})`
        : "pi-switch: reconnecting"
    case "error":
      return connection.reason ? `pi-switch: ${connection.reason}` : "pi-switch: disconnected"
    case "connected":
      return remoteClients > 0 ? `pi-switch: ${remoteClients} web` : "pi-switch: connected"
  }
}

/** The slice of `ctx.ui` the presence line needs; pi's own UIContext satisfies it. */
export interface StatusSink {
  setStatus(key: string, text: string | undefined): void
  theme?: { fg(color: "dim", text: string): string }
}

export function showPresence(ui: StatusSink, remoteClients: number): void {
  ui.setStatus(PRESENCE_STATUS_KEY, presenceStatusText(remoteClients))
}

export function showPiSwitchStatus(
  ui: StatusSink,
  connection: PiSwitchConnectionStatus,
  remoteClients: number,
): void {
  const text = piSwitchStatusText(connection, remoteClients)
  ui.setStatus(PRESENCE_STATUS_KEY, text && ui.theme ? ui.theme.fg("dim", text) : text)
}
