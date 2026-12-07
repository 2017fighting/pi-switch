import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startServer, type RunningServer } from "../src/server"
import { openPeer, type Peer } from "./helpers"

/**
 * The one test that starts a real `pi`.
 *
 * The spec puts a real pi on the map once, here: six packages are proven
 * against scripted peers, but only a real pi can prove the extension's own
 * wiring — that pi loads it, that its events reach the projection, that a
 * browser prompt becomes a pi message and comes back mirrored.
 *
 * It is gated behind `PISWITCH_SMOKE=1` because it shells out to `pi` and spends
 * a model round-trip, neither of which belongs in a suite that runs offline in
 * three seconds. Run it with:
 *
 *   PISWITCH_SMOKE=1 bun test packages/server/test/smoke.test.ts
 *
 * It never touches the user's config: `PI_CODING_AGENT_DIR` and `--session-dir`
 * point at a fresh temp directory, and the model it talks to is a local stub
 * endpoint that answers one canned assistant turn, so no credential and no
 * network are involved.
 */
const SMOKE = process.env.PISWITCH_SMOKE === "1"

/** How long a real pi gets to boot, load the extension and dial the server. */
const BOOT_TIMEOUT_MS = 60_000

/** How long the stub model turn plus the mirrored round-trip gets. */
const TURN_TIMEOUT_MS = 60_000

const TOKEN = "{{SECRET_s8k3m5p2}}"

interface Fixture {
  root: string
  server: RunningServer
  agentDir: string
  sessionDir: string
  model: { port: number; requests: number; stop(): void }
}

let fixture: Fixture | undefined
let pi: ReturnType<typeof Bun.spawn> | undefined
let browser: Peer | undefined

async function startFixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "piswitch-smoke-"))
  const agentDir = join(root, "agent")
  const sessionDir = join(root, "sessions")
  await mkdir(agentDir, { recursive: true })
  await mkdir(sessionDir, { recursive: true })

  // A model endpoint that speaks enough of `openai-completions` for one turn:
  // a streamed chunk carrying the answer, then the terminal chunk. No network,
  // no credential, and the same output on every run.
  let requests = 0
  const model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (!new URL(request.url).pathname.endsWith("/chat/completions")) {
        return new Response("Not found", { status: 404 })
      }
      requests += 1
      const chunk = (delta: unknown, finish: string | null = null) => ({
        id: "chatcmpl-smoke",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: SMOKE_MODEL,
        choices: [{ index: 0, delta, finish_reason: finish }],
      })
      const frames = [
        `data: ${JSON.stringify(chunk({ role: "assistant", content: "" }))}\n\n`,
        `data: ${JSON.stringify(chunk({ content: SMOKE_ANSWER }))}\n\n`,
        `data: ${JSON.stringify(chunk({}, "stop"))}\n\n`,
        "data: [DONE]\n\n",
      ]
      return new Response(frames.join(""), {
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      })
    },
  })

  const server = startServer({
    token: TOKEN,
    hostname: "127.0.0.1",
    port: 0,
    // No SPA on disk: this test speaks the wire, it does not paint the app.
    webDistDir: join(root, "no-web-build"),
    logLevel: "silent",
  })

  // The extension's config file, written where an isolated pi will find it.
  await writeFile(
    join(agentDir, "pi-switch.json"),
    `${JSON.stringify(
      {
        machine: { id: "smoke-machine", name: "smoke-host" },
        server: `ws://127.0.0.1:${server.port}`,
        token: TOKEN,
      },
      null,
      2,
    )}\n`,
  )

  // The stub provider, declared the way pi's own docs declare a compatible
  // endpoint. `models.json` is the file `--agent-dir` relocates.
  await writeFile(
    join(agentDir, "models.json"),
    `${JSON.stringify(
      {
        providers: {
          smoke: {
            baseUrl: `http://127.0.0.1:${model.port}/v1`,
            api: "openai-completions",
            apiKey: "smoke-key",
            models: [
              {
                id: SMOKE_MODEL,
                name: "Smoke",
                reasoning: false,
                input: ["text"],
                contextWindow: 32_000,
                maxTokens: 1_000,
              },
            ],
          },
        },
      },
      null,
      2,
    )}\n`,
  )

  return {
    root,
    server,
    agentDir,
    sessionDir,
    model: { port: model.port, get requests() { return requests }, stop: () => model.stop(true) },
  }
}

const SMOKE_MODEL = "smoke-model"
const SMOKE_ANSWER = "mirrored from a real pi"

/** The extension under test, loaded by real pi rather than imported. */
const EXTENSION_ENTRY = join(import.meta.dir, "..", "..", "extension", "src", "index.ts")

/** Start a real pi in RPC mode: a long-lived session with JSONL on stdin/stdout. */
function startPi(target: Fixture): ReturnType<typeof Bun.spawn> {
  const piBinary = Bun.which("pi")
  if (!piBinary) throw new Error("PISWITCH_SMOKE=1 needs a `pi` on PATH: this test starts the real CLI")

  return Bun.spawn({
    cmd: [
      piBinary,
      "--mode",
      "rpc",
      "-e",
      EXTENSION_ENTRY,
      "--no-mcp",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--provider",
      "smoke",
      "--model",
      SMOKE_MODEL,
      "--agent-dir",
      target.agentDir,
      "--session-dir",
      target.sessionDir,
      "--session-id",
      "smoke-session",
    ],
    // Isolated twice over: pi's own flag and the variable an extension reads.
    env: { ...process.env, PI_CODING_AGENT_DIR: target.agentDir, PISWITCH_TOKEN: TOKEN },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    cwd: target.root,
  })
}

async function until<T>(read: () => T | undefined, description: string, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = read()
    if (value !== undefined) return value
    await Bun.sleep(50)
  }
  throw new Error(`timed out waiting for ${description}`)
}

afterEach(async () => {
  browser?.close()
  browser = undefined
  pi?.kill()
  pi = undefined
  await fixture?.server.stop()
  if (fixture) await rm(fixture.root, { recursive: true, force: true })
  fixture = undefined
})

const smoke = SMOKE ? describe : describe.skip

smoke("a real pi mirrors a browser prompt", () => {
  test(
    "the extension loads, the instance joins, and a prompt becomes mirrored transcript",
    async () => {
      fixture = await startFixture()
      pi = startPi(fixture)

      browser = await openPeer(`ws://127.0.0.1:${fixture.server.port}/`, { Origin: fixture.server.origin })
      browser.send({ v: 1, type: "hello", role: "web", protocol: { min: 1, max: 1 } })
      await browser.waitFor("tree.snapshot")

      // The real extension loaded by the real pi, under the machine the isolated
      // config names, is the proof that the package wiring works.
      const joined = await browser.waitFor("instance.joined", BOOT_TIMEOUT_MS)
      const instance = (joined as unknown as { instance: { instanceId: string } }).instance
      expect(joined).toMatchObject({ machine: { id: "smoke-machine", name: "smoke-host" } })

      browser.send({ v: 1, type: "history.subscribe", instanceId: instance.instanceId })

      // A browser prompt, exactly on the wire a real one sends.
      const prompt = "say the smoke answer"
      browser.send({
        v: 1,
        type: "cmd.prompt",
        instanceId: instance.instanceId,
        requestId: "smoke-1",
        text: prompt,
        expand: true,
      })

      const accepted = await browser.waitFor("res.prompt", TURN_TIMEOUT_MS)
      expect(accepted).toMatchObject({ ok: true, disposition: "started" })

      // The user message the browser sent is mirrored back, and it carries the
      // origin the terminal would otherwise have to guess.
      const userMessage = await until(
        () =>
          browser!.messages.find(
            (message) =>
              message.type === "session.message" &&
              (message as unknown as { record: { role: string } }).record.role === "user",
          ),
        "the prompt to be mirrored",
        TURN_TIMEOUT_MS,
      )
      expect(userMessage).toMatchObject({ record: { role: "user", origin: "web", blocks: [{ text: prompt }] } })

      // And the model's answer, from the stub endpoint, arrives as transcript too.
      const assistantMessage = await until(
        () =>
          browser!.messages.find(
            (message) =>
              message.type === "session.message" &&
              (message as unknown as { record: { role: string } }).record.role === "assistant",
          ),
        "the answer to be mirrored",
        TURN_TIMEOUT_MS,
      )
      const assistantBlocks = (assistantMessage as unknown as { record: { blocks: Array<{ type: string; text?: string }> } })
        .record.blocks
      expect(assistantBlocks).toContainEqual({ type: "text", text: SMOKE_ANSWER })
      expect(fixture.model.requests).toBeGreaterThan(0)
    },
    BOOT_TIMEOUT_MS + TURN_TIMEOUT_MS * 2,
  )
})
