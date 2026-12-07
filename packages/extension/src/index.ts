import { randomUUID } from "node:crypto"
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { ExtensionConnection } from "./connection"
import { configFile, loadOrCreateConfig, resolveToken } from "./config"
import { cwdDescriptor, defaultInstanceName } from "./identity"
import { SessionBridge } from "./session-bridge"

function note(message: string): void {
  console.error(`[pi-switch] ${message}`)
}

export default function piSwitch(pi: ExtensionAPI) {
  let connection: ExtensionConnection | undefined
  let bridge: SessionBridge | undefined

  const closeConnection = (reason: string) => {
    connection?.close(reason)
    connection = undefined
    bridge = undefined
  }

  const announceName = (ctx: ExtensionContext, name: string | undefined) => {
    if (!connection) return
    connection.rename(name ?? defaultInstanceName(ctx.cwd, ctx.model?.id))
  }

  pi.on("session_start", async (_event, ctx) => {
    closeConnection("session_replaced")

    let config
    try {
      config = await loadOrCreateConfig()
    } catch (error) {
      note(`could not read ${configFile()}: ${error instanceof Error ? error.message : String(error)}`)
      return
    }

    const token = resolveToken(config)
    if (!token) {
      note(`no token: set PISWITCH_TOKEN or "token" in ${configFile()}`)
      return
    }

    const instanceId = randomUUID()
    const name = pi.getSessionName() ?? defaultInstanceName(ctx.cwd, ctx.model?.id)

    const established = new ExtensionConnection({
      server: config.server,
      token,
      hello: {
        instanceId,
        machine: config.machine,
        cwd: cwdDescriptor(ctx.cwd),
        name,
      },
      onLog: note,
    })
    try {
      established.start()
    } catch (error) {
      note(`could not connect to ${config.server}: ${error instanceof Error ? error.message : String(error)}`)
      return
    }

    connection = established
    bridge = new SessionBridge({ send: (event) => established.sendEvent(event) })
  })

  pi.on("session_info_changed", (event, ctx) => {
    announceName(ctx, event.name)
  })

  pi.on("session_shutdown", () => {
    closeConnection("session_shutdown")
  })

  // The projection: every subscription below either becomes a projected session
  // frame or nothing. pi's retry chatter (`auto_retry_*`,
  // `summarization_retry_*`), `bash_execution_update` and `session_info_changed`
  // are deliberately not wired here — the first three are noise the web never
  // draws, and the last is already `instance.updated`.
  pi.on("message_update", (event) => {
    bridge?.handle({ type: "message_update", assistantMessageEvent: event.assistantMessageEvent })
  })

  pi.on("message_end", (event) => {
    bridge?.handle({ type: "message_end", message: event.message })
  })

  pi.on("tool_execution_start", (event) => {
    bridge?.handle(event)
  })

  pi.on("tool_execution_update", (event) => {
    bridge?.handle(event)
  })

  pi.on("tool_execution_end", (event) => {
    bridge?.handle(event)
  })

  pi.on("agent_start", () => {
    bridge?.handle({ type: "agent_start" })
  })

  pi.on("agent_end", () => {
    bridge?.handle({ type: "agent_end" })
  })

  pi.on("agent_settled", (event) => {
    bridge?.handle({ type: "agent_settled", aborted: event.aborted })
  })

  pi.on("session_before_compact", (event) => {
    bridge?.handle({ type: "compaction_start", reason: event.reason, willRetry: event.willRetry })
  })

  pi.on("session_compact", (event) => {
    bridge?.handle({
      type: "compaction_end",
      reason: event.reason,
      willRetry: event.willRetry,
      entryId: event.compactionEntry.id,
      summary: event.compactionEntry.summary,
      firstKeptEntryId: event.compactionEntry.firstKeptEntryId,
    })
  })

  pi.on("session_compact_failed", (event) => {
    bridge?.handle({
      type: "compaction_failed",
      reason: event.reason,
      willRetry: event.willRetry,
      aborted: event.aborted,
      errorMessage: event.errorMessage,
    })
  })

  pi.on("thinking_level_select", (event) => {
    bridge?.handle({ type: "thinking_level_select", level: event.level })
  })

  process.once("exit", () => {
    closeConnection("process_exit")
  })
}
