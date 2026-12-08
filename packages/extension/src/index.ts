import { randomUUID } from "node:crypto"
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { PROTOCOL_VERSION, type Envelope, type Machine, type SessionSummary } from "@piswitch/protocol"
import { LIFECYCLE_COMMAND, createCommandContextRelay } from "./command-context"
import { CommandBridge } from "./commands"
import { ConfigBridge } from "./config-commands"
import { InfoBridge } from "./info"
import { CompletionBridge, supportedThinkingLevels } from "./completion"
import { ExtensionConnection } from "./connection"
import {
  configFile,
  loadOrCreateConfig,
  loadOrCreateConfigWithStatus,
  readMachine,
  resolveServer,
  resolveToken,
  writeConnectionConfig,
  writeMachineName,
} from "./config"
import { HistoryBridge, committedEntryId, headEvent } from "./history"
import { cwdDescriptor, defaultInstanceName } from "./identity"
import { InteractionBridge } from "./interaction"
import { LifecycleBridge, projectSessionTree, type SessionTreeNode } from "./lifecycle"
import { MACHINE_COMMAND, createMachineFollower, runMachineCommand } from "./machine"
import { showPiSwitchStatus, type PiSwitchConnectionStatus, type StatusSink } from "./presence"
import { SessionBridge } from "./session-bridge"
import { PISWITCH_COMMAND, firstRunGuidance, runPiSwitchCommand } from "./setup"

function note(message: string, ctx?: ExtensionContext): void {
  // Never write raw stderr over pi's TUI: interactive status belongs in setStatus().
  if (ctx?.mode === "tui" || ctx?.hasUI) return
  console.error(`[pi-switch] ${message}`)
}

/**
 * The earliest user message the session persisted after `previousLeafId`. The
 * user entry does not exist when `message_end` fires, and walking the leaf chain
 * keeps two back-to-back queued prompts from claiming the same id.
 */
function userEntryAfter(
  session: ExtensionContext["sessionManager"],
  previousLeafId: string | null,
): string | undefined {
  const chain = []
  let cursor = session.getLeafId()
  let reachedPrevious = previousLeafId === null

  while (cursor) {
    if (cursor === previousLeafId) {
      reachedPrevious = true
      break
    }
    const entry = session.getEntry(cursor)
    if (!entry) break
    chain.push(entry)
    cursor = entry.parentId
  }

  if (!reachedPrevious) return undefined
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const entry = chain[index]
    if (entry.type === "message" && entry.message.role === "user") return entry.id
  }
  return undefined
}

/** pi's session list as the `/resume` picker draws it. */
function sessionSummary(info: {
  path: string
  name?: string
  firstMessage: string
  modified: Date
  messageCount: number
}): SessionSummary {
  return {
    path: info.path,
    name: info.name ?? null,
    firstMessage: info.firstMessage,
    modifiedAt: info.modified.getTime(),
    messageCount: info.messageCount,
  }
}

export default function piSwitch(pi: ExtensionAPI) {
  let connection: ExtensionConnection | undefined
  let bridge: SessionBridge | undefined
  let commands: CommandBridge | undefined
  let history: HistoryBridge | undefined
  let interactions: InteractionBridge | undefined
  let lifecycle: LifecycleBridge | undefined
  let config: ConfigBridge | undefined
  let info: InfoBridge | undefined
  let completion: CompletionBridge | undefined
  /** The live context of the bound session: where `history.page` reads from. */
  let sessionContext: ExtensionContext | undefined
  /** The terminal footer the status line is drawn in, while a session is bound. */
  let presenceUi: StatusSink | undefined
  let connectionStatus: PiSwitchConnectionStatus = { phase: "closed" }
  let remoteClients = 0
  let onboardingNotified = false

  const refreshStatus = () => {
    if (presenceUi) showPiSwitchStatus(presenceUi, connectionStatus, remoteClients)
  }

  // Registered once per load, because pi hands session control to a command
  // handler only: the browser's lifecycle actions are parked in the relay and
  // executed by this extension's own command (#24).
  const commandContext = createCommandContextRelay({
    sendUserMessage: (text, options) => pi.sendUserMessage(text, options),
  })
  pi.registerCommand(LIFECYCLE_COMMAND, {
    description: "PiSwitch: run a session lifecycle action the browser asked for",
    handler: (_args, command) => commandContext.handle(command),
  })

  // The machine name is shared state in the config file, so this command writes
  // the file: every pi on the machine, this one included, re-reads it on its
  // heartbeat and announces what it finds.
  pi.registerCommand(MACHINE_COMMAND, {
    description: "PiSwitch: rename this machine, for every pi on it",
    handler: (args, ctx) =>
      runMachineCommand(args, {
        write: (name) => writeMachineName(name),
        notify: (message) => ctx.ui.notify(message, "info"),
      }),
  })

  pi.registerCommand(PISWITCH_COMMAND, {
    description: "PiSwitch: show status or configure server, token, and machine",
    handler: (args, ctx) =>
      runPiSwitchCommand(args, {
        status: () => ({ connection: connectionStatus, remoteClients }),
        read: () => loadOrCreateConfig(),
        write: (patch) => writeConnectionConfig(patch),
        reconnect: async () => {
          sessionContext = ctx
          await connectSession(ctx, false)
        },
        notify: (message, level = "info") => ctx.ui.notify(message, level),
      }),
  })

  const closeConnection = (reason: string) => {
    // The binding is over: nothing is watching it any more, whatever the socket
    // still says on its way out.
    remoteClients = 0
    connectionStatus = { phase: "closed" }
    refreshStatus()
    presenceUi = undefined
    interactions?.handleSessionShutdown()
    connection?.close(reason)
    connection = undefined
    bridge = undefined
    commands = undefined
    history = undefined
    interactions = undefined
    lifecycle = undefined
    completion = undefined
  }

  const modelRef = (ctx: ExtensionContext): string | null =>
    ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null

  const announceName = (ctx: ExtensionContext, name: string | undefined) => {
    if (!connection) return
    connection.rename(name ?? defaultInstanceName(ctx.cwd, ctx.model?.id), modelRef(ctx))
  }

  const announceHead = (ctx: ExtensionContext) => {
    connection?.sendEvent(headEvent(ctx.sessionManager))
  }

  /**
   * Tell the server which entry the record it just received became, and where the
   * session now stands. Both are only observable after pi persists the message,
   * which is one macrotask after the handler: read on `setImmediate` and again on
   * a zero timer, because their order flips under load.
   */
  const announceCommit = (ctx: ExtensionContext, previousLeafId: string | null) => {
    let attempts = 0
    let announced = false
    const attempt = () => {
      attempts += 1
      if (!connection || announced) return

      const entryId = committedEntryId(ctx.sessionManager, previousLeafId)
      if (entryId) {
        connection.sendEvent({ v: PROTOCOL_VERSION, type: "session.entry_id", entryId })
      }
      if (entryId || attempts >= 2) {
        announced = true
        announceHead(ctx)
      }
    }
    setImmediate(attempt)
    setTimeout(attempt, 0)
  }

  async function connectSession(ctx: ExtensionContext, notifyOnboarding: boolean): Promise<void> {
    closeConnection("session_replaced")
    sessionContext = ctx

    let loaded
    try {
      loaded = await loadOrCreateConfigWithStatus()
    } catch (error) {
      connectionStatus = { phase: "error", reason: "config error" }
      showPiSwitchStatus(ctx.ui, connectionStatus, 0)
      note(`could not read ${configFile()}: ${error instanceof Error ? error.message : String(error)}`, ctx)
      return
    }

    const { config: loadedConfig, created } = loaded
    let server: string
    try {
      server = resolveServer(loadedConfig).server
    } catch (error) {
      connectionStatus = { phase: "error", reason: "config error" }
      showPiSwitchStatus(ctx.ui, connectionStatus, 0)
      note(error instanceof Error ? error.message : String(error), ctx)
      return
    }
    const token = resolveToken(loadedConfig)
    if (notifyOnboarding && !onboardingNotified && ctx.hasUI) {
      const guidance = firstRunGuidance({
        created,
        hasToken: Boolean(token),
        machineName: loadedConfig.machine.name,
        configPath: configFile(),
      })
      if (guidance) {
        onboardingNotified = true
        ctx.ui.notify(guidance, "info")
      }
    }

    if (!token) {
      connectionStatus = { phase: "error", reason: "no token" }
      showPiSwitchStatus(ctx.ui, connectionStatus, 0)
      note(`no token: set PISWITCH_TOKEN or "token" in ${configFile()}`, ctx)
      return
    }

    const instanceId = randomUUID()
    const name = pi.getSessionName() ?? defaultInstanceName(ctx.cwd, ctx.model?.id)

    // The machine name is read again on every heartbeat, so a rename written by
    // another pi on this machine reaches this one — and its server — within one beat.
    const follower = createMachineFollower({
      initial: loadedConfig.machine,
      read: () => readMachine(),
      announce: (announced) => connection?.renameMachine(announced),
    })

    presenceUi = ctx.ui
    connectionStatus = { phase: "connecting" }
    remoteClients = 0
    refreshStatus()

    const established = new ExtensionConnection({
      server,
      token,
      hello: {
        instanceId,
        machine: loadedConfig.machine,
        cwd: cwdDescriptor(ctx.cwd),
        name,
        model: modelRef(ctx),
      },
      onCommand: (frame) => {
        commands?.handleFrame(frame)
        void lifecycle?.handleFrame(frame)
        void config?.handleFrame(frame)
        info?.handleFrame(frame)
      },
      onLog: (message) => note(message, ctx),
      onStatus: (status) => {
        connectionStatus = status
        refreshStatus()
      },
      onPlugin: (frame: Envelope) => {
        interactions?.handleAnswer(frame)
      },
      onOpen: () => {
        announceHead(ctx)
        established.sendEvent({ v: PROTOCOL_VERSION, type: "session.thinking_level", level: pi.getThinkingLevel() })
        completion?.push()
      },
      onHeartbeat: () => {
        void follower.refresh()
      },
      onPresence: (count) => {
        remoteClients = count
        interactions?.handlePresence(count)
        refreshStatus()
      },
      onRequest: (frame: Envelope) => {
        if (frame.type === "plugin.listPending") {
          interactions?.handleListPending(frame, String(frame.requestId))
          return
        }
        if (completion?.handleFrame(frame)) return
        history?.handleFrame(frame)
      },
    })
    try {
      established.start()
    } catch (error) {
      connectionStatus = { phase: "error", reason: "dial error" }
      refreshStatus()
      note(`could not connect to ${server}: ${error instanceof Error ? error.message : String(error)}`, ctx)
      return
    }

    connection = established
    bridge = new SessionBridge({ send: (event) => established.sendEvent(event) })
    const session = ctx.sessionManager
    commands = new CommandBridge({
      target: {
        isIdle: () => ctx.isIdle(),
        sendUserMessage: (content, options) => pi.sendUserMessage(content, options),
        abort: () => ctx.abort(),
        appendEntry: (customType, data) => pi.appendEntry(customType, data),
        leafId: () => session.getLeafId(),
        userEntryAfter: (previousLeafId) => userEntryAfter(session, previousLeafId),
      },
      send: (frame) => established.sendFrame(frame),
    })
    history = new HistoryBridge({
      read: () => sessionContext?.sessionManager,
      send: (reply) => established.reply(reply),
    })
    info = new InfoBridge({
      target: {
        branch: () => session.getBranch(),
        contextUsage: () => ctx.getContextUsage(),
        modelId: () => (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined),
        sessionName: () => ctx.sessionManager.getSessionName(),
        sessionId: () => ctx.sessionManager.getSessionId(),
      },
      send: (frame) => established.sendFrame(frame),
    })
    config = new ConfigBridge({
      target: {
        setModel: async (reference) => {
          const slash = reference.indexOf("/")
          if (slash <= 0) return false
          const model = ctx.modelRegistry.find(reference.slice(0, slash), reference.slice(slash + 1))
          if (!model) return false
          const ok = await pi.setModel(model)
          if (ok) {
            connection?.rename(pi.getSessionName() ?? defaultInstanceName(ctx.cwd, model.id), reference)
            completion?.push()
          }
          return ok
        },
        setThinkingLevel: (level) => {
          if (!supportedThinkingLevels(ctx.model).includes(level)) return false
          pi.setThinkingLevel(level as Parameters<typeof pi.setThinkingLevel>[0])
          bridge?.handle({ type: "thinking_level_select", level })
          completion?.push()
          return true
        },
        setSessionName: (name) => pi.setSessionName(name),
        compact: (instructions) => ctx.compact(instructions ? { customInstructions: instructions } : undefined),
        settings: () => pi.getSettings(),
      },
      send: (frame) => established.sendFrame(frame),
    })
    interactions = new InteractionBridge({
      events: pi.events,
      send: (frame) => established.sendFrame(frame),
    })
    interactions.handleSessionStart()
    lifecycle = new LifecycleBridge({
      target: {
        // Session control exists on pi's command context only; the relay parks
        // the action until pi runs this extension's command (#24).
        newSession: () => commandContext.run((command) => command.newSession()),
        switchSession: (sessionPath) => commandContext.run((command) => command.switchSession(sessionPath)),
        navigateTree: async (entryId) => {
          const outcome = await commandContext.run((command) => command.navigateTree(entryId))
          if (!outcome.cancelled) announceHead(ctx)
          return outcome
        },
        fork: (entryId, position) => commandContext.run((command) => command.fork(entryId, { position })),
        reload: () => commandContext.run((command) => command.reload()),
        // `shutdown` needs no command context, and pi defers it until the run settles.
        shutdown: () => ctx.shutdown(),
        leafId: () => sessionContext?.sessionManager.getLeafId() ?? null,
        listSessions: async () => {
          const { SessionManager } = await import("@earendil-works/pi-coding-agent")
          const sessions = await SessionManager.list(ctx.cwd)
          return sessions.map(sessionSummary)
        },
        sessionTree: () => {
          const manager = sessionContext?.sessionManager
          return projectSessionTree((manager?.getTree() ?? []) as SessionTreeNode[], manager?.getLeafId() ?? null)
        },
      },
      send: (frame) => established.sendFrame(frame),
    })
    completion = new CompletionBridge({
      source: {
        commands: () =>
          pi.getCommands().map((command) => ({
            name: command.name,
            kind: command.source,
            description: command.description ?? "",
            available: true,
          })),
        models: () =>
          ctx.modelRegistry.getAvailable().map((model) => ({
            provider: model.provider,
            id: model.id,
            name: model.name,
          })),
        thinkingLevels: () => supportedThinkingLevels(ctx.model),
        currentModel: () => modelRef(sessionContext ?? ctx),
        currentThinkingLevel: () => pi.getThinkingLevel(),
        cwd: () => sessionContext?.cwd ?? ctx.cwd,
      },
      send: (frame) => established.sendFrame(frame),
    })
  }

  pi.on("session_start", async (_event, ctx) => {
    await connectSession(ctx, true)
  })

  pi.on("session_info_changed", (event, ctx) => {
    announceName(ctx, event.name)
  })

  // pi re-discovers extensions, templates and skills on startup and on
  // `/reload`; the same reload re-reads settings, so the bounded lists are
  // rebuilt and pushed again rather than cached on the server.
  pi.on("resources_discover", () => {
    completion?.push()
  })

  pi.on("session_shutdown", () => {
    closeConnection("session_shutdown")
    sessionContext = undefined
  })

  // The projection: every subscription below either becomes a projected session
  // frame or nothing. pi's retry chatter (`auto_retry_*`,
  // `summarization_retry_*`), `bash_execution_update` and `session_info_changed`
  // are deliberately not wired here — the first three are noise the web never
  // draws, and the last is already `instance.updated`.
  pi.on("input", (event) => {
    commands?.handleInput({ source: event.source })
  })

  pi.on("message_update", (event) => {
    bridge?.handle({ type: "message_update", assistantMessageEvent: event.assistantMessageEvent })
  })

  pi.on("message_end", (event, ctx) => {
    const previousLeafId = ctx.sessionManager.getLeafId()
    const web = commands?.handleMessageEnd(event.message)
    bridge?.handle({ type: "message_end", message: event.message, ...(web ? { origin: "web" as const } : {}) })
    if (bridge) announceCommit(ctx, previousLeafId)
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
    commands?.handleSettled()
  })

  pi.on("session_before_compact", (event) => {
    bridge?.handle({ type: "compaction_start", reason: event.reason, willRetry: event.willRetry })
  })

  pi.on("session_compact", (event, ctx) => {
    bridge?.handle({
      type: "compaction_end",
      reason: event.reason,
      willRetry: event.willRetry,
      entryId: event.compactionEntry.id,
      summary: event.compactionEntry.summary,
      firstKeptEntryId: event.compactionEntry.firstKeptEntryId,
    })
    // Compaction appends an entry, so the count the browser paints is now stale.
    announceHead(ctx)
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
    completion?.push()
  })

  pi.on("model_select", (_event, ctx) => {
    announceName(ctx, pi.getSessionName())
    completion?.push()
  })

  process.once("exit", () => {
    closeConnection("process_exit")
  })
}
