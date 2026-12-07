# PiSwitch

PiSwitch gives one running **pi** a second window: a web client that mirrors the
terminal session and can act on it from anywhere. A small extension inside pi
opens a socket to a Bun server; the server fans the session out to browsers and
relays their commands back. The terminal stays authoritative — the browser can
attach and detach without touching the session.

The words this project uses have one spelling each; [GLOSSARY.md](./GLOSSARY.md)
is the contract for them (machine, cwd, instance, tree, live, stale, gone,
grace period, terminal, web client, origin, plugin, interaction, renderer, SDK).

## Packages

| Package | What it is |
| --- | --- |
| `packages/protocol` | The wire: one JSON envelope, schemas for every frame, chunking and reassembly. No runtime state. |
| `packages/server` | The Bun process. Serves the web build, both socket hops (`/ext` and `/`), the hub that holds the tree, liveness timers and history ring. |
| `packages/web` | The Vite + React SPA: tree, transcript, composer, interaction cards. |
| `packages/extension` | The pi package. Binds a session, projects pi's events onto the wire, answers commands, reads history. |
| `packages/sdk` | What a plugin codes against to put an interaction to the human through either window. |
| `packages/ask-user-question` | The question plugin, a hard fork of `@juicesharp/rpiv-ask-user-question` that answers the web through the SDK. |
| `packages/ask-user-question-renderer` | The web renderer for that plugin's questionnaires. |

## Running it

```sh
bun run build && bun run start
```

`PISWITCH_TOKEN` must be set: it is the bearer token the extension presents on
`/ext`, and the server refuses to start without it.

```sh
PISWITCH_TOKEN="$(openssl rand -hex 32)" bun run start --host 127.0.0.1 --port 7777
```

The server binds loopback and refuses nothing else: `--host`, `--port`,
`--allow-origin`, `--web-dist`, `--stale-after-ms`, `--gone-after-ms` and
`--log-level` are the knobs (`bun run start --help`).

The extension side reads `~/.pi/agent/pi-switch.json` — relocated by
`PI_CODING_AGENT_DIR`, the same variable pi uses — and creates it on first run:

```json
{
  "machine": { "id": "…", "name": "laptop" },
  "server": "ws://127.0.0.1:7777",
  "token": ""
}
```

The token comes from `PISWITCH_TOKEN` when that is set and from the file's
`token` otherwise, so one machine can point at one server without exporting a
variable in every shell. The machine id is minted once; every pi instance on that
machine reads the same file, which is also how a machine rename reaches them:
`pi /piswitch-machine <name>` rewrites it, and each pi announces the new name on
its next heartbeat, no restart needed.

### A single binary

`bun run build` emits the web build under `packages/web/dist` and bundles the
server; the server reads the SPA from disk in development. For deployment,
`bun run build:binary` compiles one executable with the web build embedded:

```sh
bun run build:binary
PISWITCH_TOKEN=… ./packages/server/dist/piswitch --host 127.0.0.1 --port 7777
```

The compiled server serves its embedded assets when it has them and falls back
to `--web-dist` on disk otherwise, so the same code serves both a binary and a
dev checkout.

## Deployment notes

Read this before putting PiSwitch behind a reverse proxy.

- **A proxy protecting the whole site will also block `/ext`.** The extension
  hop is a WebSocket the machines dial; a proxy that requires a session cookie or
  redirects to a login page breaks every machine with a 302 it cannot follow.
  Allow `/ext` through the proxy unredirected, and leave its authentication to
  the origin: the server checks `Authorization: Bearer $PISWITCH_TOKEN` on the
  upgrade request itself, so a proxy that strips or rewrites that header breaks
  the hop. Never put the token in a URL or a query string — it would land in
  proxy and server logs.
- **`/` belongs to the proxy's authentication.** The browser hop is deliberately
  unauthenticated at the origin: PiSwitch ships no second login, pairing flow or
  account system, so the proxy is what decides who may open the page. The server
  does check the WebSocket `Origin` header against its own origin and
  `--allow-origin`, which stops a random open page from driving your terminals —
  that is not authentication and not a substitute for the proxy.
- **Never expose `/` unauthenticated on `0.0.0.0`.** A wildcard bind publishes a
  UI that can prompt, abort and steer every attached pi to anyone who finds the
  port. Keep the default loopback bind and let the proxy be the only thing that
  reaches it.
- **`PISWITCH_TOKEN` is the server's whole secret.** The extension's copy lives
  in `~/.pi/agent/pi-switch.json` (or in `PISWITCH_TOKEN` on the machine), and
  anyone holding it can join the extension hop.
- The server holds nothing on disk, so restarting it is always safe: the tree is
  rebuilt from the machines as they reconnect.

## Tests

```sh
bun test
```

The suite runs against real sockets where the subject is the wire. Three seams,
outermost first: the wire (server and protocol, driven by scripted extension and
browser peers), the bus (the SDK over pi's event bus with a fake extension API),
and the fork's own answer gate.

**The real-pi smoke test is gated.** It starts an actual `pi` with the extension
attached and spends a model round-trip, so a plain `bun test` skips it:

```sh
PISWITCH_SMOKE=1 bun test packages/server/test/smoke.test.ts
```

Run it when you change the extension's wiring or the projection of a pi event —
it is the only test that proves real pi loads the extension and that a browser
prompt comes back as mirrored transcript. It needs a `pi` on `PATH`; everything
else is local. The pi it starts is isolated (`PI_CODING_AGENT_DIR` and
`--session-dir` in a fresh temp directory, never your own config) and points at
a stub model endpoint in the test process, so no credential and no network are
involved. It finishes in about a second.