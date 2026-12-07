import { afterEach, describe, expect, test } from "bun:test"
import { startServer, type RunningServer } from "@piswitch/server"
import { openPeer, type Peer } from "../../server/test/helpers"
import { ExtensionConnection, extensionSocketUrl } from "../src/connection"

const TOKEN = "{{SECRET_q7m2v4x8}}"

let server: RunningServer | undefined
let browser: Peer | undefined
let connection: ExtensionConnection | undefined

afterEach(async () => {
  browser?.close()
  browser = undefined
  connection?.close("test_done")
  connection = undefined
  await server?.stop()
  server = undefined
})

describe("extension connection", () => {
  test("the configured base URL becomes the extension hop", () => {
    expect(extensionSocketUrl("ws://127.0.0.1:7777")).toBe("ws://127.0.0.1:7777/ext")
    expect(extensionSocketUrl("ws://127.0.0.1:7777/ext")).toBe("ws://127.0.0.1:7777/ext")
    expect(extensionSocketUrl("wss://switch.example/base")).toBe("wss://switch.example/base")
  })

  test("dial, hello, rename and a clean close are visible through the server", async () => {
    server = startServer({
      token: TOKEN,
      hostname: "127.0.0.1",
      port: 0,
      logLevel: "silent",
    })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      hello: {
        instanceId: "extension-instance",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "refactor-wire",
      },
    })
    connection.start()

    const joined = await browser.waitFor("instance.joined")
    expect(joined).toMatchObject({
      machine: { id: "machine-1", name: "workstation" },
      instance: {
        instanceId: "extension-instance",
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "refactor-wire",
        state: "live",
      },
    })

    connection.rename("renamed-at-terminal")
    const updated = await browser.waitFor("instance.updated")
    expect(updated).toMatchObject({ instance: { instanceId: "extension-instance", name: "renamed-at-terminal" } })

    connection.close("session_shutdown")
    const left = await browser.waitFor("instance.left")
    expect(left).toMatchObject({ instanceId: "extension-instance" })
  })

  test("heartbeats keep the instance live past the stale window", async () => {
    server = startServer({
      token: TOKEN,
      hostname: "127.0.0.1",
      port: 0,
      staleAfterMs: 120,
      goneAfterMs: 120,
      logLevel: "silent",
    })

    browser = await openPeer(`ws://127.0.0.1:${server.port}/`, { Origin: server.origin })
    browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
    await browser.waitFor("tree.snapshot")

    connection = new ExtensionConnection({
      server: `ws://127.0.0.1:${server.port}`,
      token: TOKEN,
      heartbeatMs: 40,
      hello: {
        instanceId: "heartbeat-instance",
        machine: { id: "machine-1", name: "workstation" },
        cwd: { path: "/home/dev/project", label: "~/project" },
        name: "heartbeat",
      },
    })
    connection.start()
    await browser.waitFor("instance.joined")

    await Bun.sleep(300)
    expect(browser.messages.some((message) => message.type === "instance.stale")).toBe(false)
  })
})
