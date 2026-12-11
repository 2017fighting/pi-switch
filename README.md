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

### Quickstart & first-run setup

Initialize `~/.pi/agent/pi-switch.json` and generate a shared token in one step:

```sh
bun run setup
# or with the compiled binary:
./piswitch setup --server ws://127.0.0.1:7777 --machine laptop
```

`setup` mints the machine id once, generates a 32-byte hex token if none is
present yet, writes `~/.pi/agent/pi-switch.json` (mode `0600`), and prints the
server command to run:

```sh
bun run build && PISWITCH_TOKEN=… bun run start --host 127.0.0.1 --port 7777
```

`PISWITCH_TOKEN` must be set on the server: it is the bearer token the
extension presents on `/ext`, and the server refuses to start without it.
The server binds loopback and refuses nothing else: `--host`, `--port`,
`--allow-origin`, `--web-dist`, `--stale-after-ms`, `--gone-after-ms` and
`--log-level` are the knobs (`bun run start --help`).

### Installing & configuring the extension

Load the bundled extension directly with `pi -e`, or install the standalone
bundle from a release archive:

```sh
# From the repository — pi clones it, runs `npm install` for the few runtime
# dependencies, and loads the TypeScript sources; no build step:
pi install git:github.com/2017fighting/pi-switch@v0.1.2   # pin a release
pi install git:github.com/2017fighting/pi-switch          # or follow main

# From a release archive (or dist/release after `bun run build:release`):
pi install ./extension
pi install ./ask-user-question   # optional: answerable questionnaires in terminal & web

# Or directly from a checkout:
bun run build
pi -e ./packages/extension/dist/index.js
```

The repository is one pi package and both extensions come with it: its root
`package.json` lists `packages/extension/src/index.ts` and
`packages/ask-user-question/index.ts` under `pi.extensions`, so a git install
adds the questionnaire too — there is no separate source for it.

Workspace dependencies are written as `"*"`, not Bun's `"workspace:*"`: pi
installs a git package with `npm install`, which rejects the `workspace:`
protocol, and npm links the workspace packages from a plain range just as Bun
does.

On first run, the extension reads `~/.pi/agent/pi-switch.json` — relocated by
`PI_CODING_AGENT_DIR`, the same variable pi uses — and creates it if missing:

```json
{
  "machine": { "id": "…", "name": "laptop" },
  "server": "ws://127.0.0.1:7777",
  "token": ""
}
```

If no token is configured yet, pi shows a dim `pi-switch: no token` status
line and a one-time onboarding notice. You can configure and connect live
inside `pi` without restarting:

- `/piswitch` or `/piswitch status` — show connection state, machine id, server (and where it came from), and config path
- `/piswitch setup <ws-url> <token> [machine-name]` — save settings and connect immediately
- `/piswitch server <ws-url>` / `/piswitch token <token>` — update either field and reconnect
- `/piswitch machine <name>` (or `/piswitch-machine <name>`) — rename the machine in `pi-switch.json`; every other pi on the machine picks up the change on its next heartbeat

The server URL and token each come from the environment when set
(`PISWITCH_SERVER`, `PISWITCH_TOKEN`) and from the file's `server` and `token`
otherwise, so one machine can point at one server without exporting a variable
in every shell. An env value wins over the file, is validated, and
`/piswitch status` names it when it is in effect; the file still holds the
fallback every other shell uses.

## Troubleshooting

Each entry starts with what you see, then what it means in PiSwitch's terms,
then the checks to run in order.

### The server refuses to start

The server exits instead of starting, and prints `PISWITCH_TOKEN must be set to
the shared token the extension presents.`

The server checks every extension against `PISWITCH_TOKEN`, and it has no token
to check against, so it refuses to start rather than open the extension hop
unauthenticated. The token is the server's whole secret: the extension presents
it on `/ext`, and the extension keeps its copy in `~/.pi/agent/pi-switch.json`
(or in `PISWITCH_TOKEN` on the machine).

1. Run `piswitch setup` (`bun run setup` in a checkout). It generates a token
   if `~/.pi/agent/pi-switch.json` has none, writes the file, and prints the
   server command with `PISWITCH_TOKEN` set.
2. If the token is already in `~/.pi/agent/pi-switch.json`, start the server
   with `PISWITCH_TOKEN` set to that file's `token` value.

### An instance never appears in the tree

The terminal is open, but the web client's tree shows no instance for it.

An instance comes into being when the extension binds, and it enters the tree
when the server accepts the binding the extension announces and lets the web
client's own hop through. Three things break that chain:

- the extension is not bound, so nothing was announced;
- the extension's token differs from the server's `PISWITCH_TOKEN`, so the
  server turns the announcement away;
- the web client's origin is not allowed, so its hop is refused and the tree
  never arrives.

Check these in order:

1. Check the extension's binding and token. In the terminal, `/piswitch status`
   shows the extension's state, the machine id, the server and where it came
   from, and the config path: an extension that is not bound announces no
   instance, and a missing token leaves the dim `pi-switch: no token` status
   line. Then compare the `token` in `~/.pi/agent/pi-switch.json` against the
   `PISWITCH_TOKEN` the server was started with; they must be the same value,
   and a `PISWITCH_TOKEN` exported in the terminal's shell wins over the file's.
   `/piswitch setup <ws-url> <token> [machine-name]` saves both and connects
   immediately, so the instance appears without a restart.
2. If the web client is opened at a proxied or otherwise non-default URL, check
   that the server was started with `--allow-origin` set to that origin (or
   `PISWITCH_ALLOW_ORIGIN`): the server refuses the web client's hop from any
   origin other than its own. If both are right, watch the server's output while
   the terminal and the web client try again: the server writes JSON lines to
   stderr, and every hop it accepts and every one it turns away already prints
   there at the default `info` level. `--log-level` only changes which levels
   print: `--log-level silent` hides those lines, and `debug` or `trace` print
   everything `info` prints plus whatever is logged at those levels (nothing
   today).

### An instance shows as stale or gone while the terminal is open

The terminal is still open, but the web client's tree shows the instance greyed
and read-only, or no longer shows it at all.

Both are liveness states of the instance, not of the terminal. The extension
heartbeats to the server while it is bound. When those heartbeats stop, the
instance stays in the tree as `stale` for the grace period: greyed and
read-only, so no command reaches it. When the grace period runs out before a
heartbeat arrives, the instance is `gone`: it has left the tree, and nothing
about it survives on the server.

Check these in order:

1. In the terminal, run `/piswitch status` (or read the `pi-switch` line under
   the editor). The line has two forms that mean the socket is held:
   `pi-switch: connected` when no web client is watching, and
   `pi-switch: 2 web` when two web clients are. `pi-switch: reconnecting` means
   it is not held. The server decides which state the instance is in: only the
   extension's own automatic reconnect dials again with the same binding, so
   the heartbeat that follows returns the same `stale` instance to `live` in
   place. An instance still greyed while the line reports web clients is one
   whose heartbeats the server is not receiving. `/piswitch server <ws-url>`
   and `/piswitch setup <ws-url> <token> [machine-name]` are not that
   reconnect: each one ends the binding and binds afresh, so a new instance
   joins the tree in place of the old one.
2. Read the server's command to see the two windows: `--stale-after-ms` is the
   missed-heartbeat window before an instance is `stale`, and `--gone-after-ms`
   is the stale window before it is `gone`. A `stale` instance is inside the
   grace period; one that has left the tree has passed it. If the states are
   still unclear, watch the server's output while the extension connects and
   stops: at the default `info` level it prints a line when an instance joins,
   when it leaves, and when it is dropped because its socket closed without a
   goodbye. A dropped instance is the one that stays listed, greyed, until the
   grace period runs out. Only `--log-level silent` hides those lines; `debug`
   and `trace` add nothing to them today.

### A single binary & release bundle

`bun run build` emits the web build under `packages/web/dist` and bundles all
workspace packages; the server reads the SPA from disk in development. For
deployment, `bun run build:binary` compiles one executable with the web build
embedded:

```sh
bun run build:binary
PISWITCH_TOKEN=… ./packages/server/dist/piswitch --host 127.0.0.1 --port 7777
```

The compiled server serves its embedded assets when it has them and falls back
to `--web-dist` on disk otherwise, so the same code serves both a binary and a
dev checkout.

To produce a complete distributable bundle (`piswitch` binary, standalone
`extension/` and `ask-user-question/` pi packages with no workspace dependencies,
`README.md`, and `SHA256SUMS`) under `dist/release/`:

```sh
bun run build:release
# or as a tarball:
bun run build:release --archive dist/piswitch.tar.gz
```

### Container image (GHCR)

Multi-arch images (`linux/amd64`, `linux/arm64`, non-root distroless) are
published to `ghcr.io/2017fighting/pi-switch`:

```sh
docker run --rm -p 127.0.0.1:7777:7777 \
  -e PISWITCH_TOKEN=… \
  -e PISWITCH_ALLOW_ORIGIN=https://piswitch.example.com \
  ghcr.io/2017fighting/pi-switch:0.1.1
```

The container defaults `PISWITCH_HOST=0.0.0.0` and `PISWITCH_PORT=7777` so it is
reachable from Docker port mappings and Kubernetes Services, exposes `/healthz`
on port `7777`, and holds nothing on disk (compatible with
`readOnlyRootFilesystem: true`). Set `PISWITCH_ALLOW_ORIGIN` (comma-separated)
when TLS terminates at a reverse proxy/Ingress so browser WebSocket `Origin`
checks accept the external `https://` origin.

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