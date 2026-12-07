import { randomUUID } from "node:crypto"
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { ExtensionConnection } from "./connection"
import { configFile, loadOrCreateConfig, resolveToken } from "./config"
import { cwdDescriptor, defaultInstanceName } from "./identity"

function note(message: string): void {
  console.error(`[pi-switch] ${message}`)
}

export default function piSwitch(pi: ExtensionAPI) {
  let connection: ExtensionConnection | undefined

  const closeConnection = (reason: string) => {
    connection?.close(reason)
    connection = undefined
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

    connection = new ExtensionConnection({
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
      connection.start()
    } catch (error) {
      note(`could not connect to ${config.server}: ${error instanceof Error ? error.message : String(error)}`)
      connection = undefined
    }
  })

  pi.on("session_info_changed", (event, ctx) => {
    announceName(ctx, event.name)
  })

  pi.on("session_shutdown", () => {
    closeConnection("session_shutdown")
  })

  process.once("exit", () => {
    closeConnection("process_exit")
  })
}
