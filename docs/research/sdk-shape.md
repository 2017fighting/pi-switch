# SDK shape: how a plugin asks the human something from a remote client

Research ticket: <https://github.com/2017fighting/pi-switch/issues/2> (wayfinder:research, AFK).
Map: <https://github.com/2017fighting/pi-switch/issues/1>.

**Provenance convention.** Every claim below is either
`[S]` **stated by the source** at the cited `path:line` (quoted or paraphrased faithfully), or
`[I]` **my inference** from those sources. Nothing here is from a blog post, a summary, or memory;
everything was read on disk at the pinned checkouts listed in [Sources](#sources). Where a source
is silent or two sources disagree, that is recorded in [Contradictions and missing
evidence](#contradictions-and-missing-evidence) rather than smoothed over.

---

## 1. Answer

**Recommendation: a fourth shape — a plugin-agnostic *interaction envelope* carried over `pi.events`,
with the plugin owning `kind` + payload + the first-answer-wins gate, and the web owning a
statically-bundled renderer registry keyed by `kind`/`version`.**

It is candidate 3's *transport semantics*, generalized past one plugin: `rpiv-ask-user-question`
already ships exactly the contract the ticket asks for — one channel out with the question, one
channel in with the answer, one channel out with the verdict, payloads that must survive JSON, and a
single `settle()` gate that both the terminal dialog and a remote answer share
(`events.ts:4-16`, `answer-channel.ts:46-52`) — and that contract is *already published* as a
browser-safe `./events` subpath (`package.json` exports; `docs/tool-schema.md:126-128`). What it
lacks is generality: it is one plugin's channel names, so `packages/extension` would have to know
`rpiv:*` and every future plugin's names. The envelope fixes that by moving only *addressing*
(`interactionId`, `kind`, `version`) into the SDK and leaving every byte of `payload`/`answer`
opaque to the extension and server — which is how `rpiv` itself already works internally: the
channel routes, the plugin validates (`answer-channel.ts:88-96`). Candidate 2's insight is kept and
its machinery dropped: paseo's plugin renderer is registered as
`{ kind, version, schema, Component }` and matched at render time by `kind` + `version`
(`client/contracts.ts:364-369`; `packages/app/src/plugins/timeline/view.tsx:51`) — we take that
registry shape and load renderers **statically**, as the map already decided, instead of copying
paseo's daemon-side esbuild compile + SHA-256-hashed bundle cache + IndexedDB store + injected
React/zod runtime (`compiler-build.ts:407-423`, `messages.ts:7641-7656`,
`client-bundles/store.ts:14-55`, `evaluate.ts:1-16`). Candidate 1 (schema-derived UI) is rejected as
the *primary* shape on direct evidence from the first consumer: when `rpiv` cannot render its own
dialog and falls back to a generic form walker, it loses the preview pane, the tab bar, the Submit
tab and notes, and multi-select degrades to a comma-separated text box (`rpc-fallback.ts:14-18`;
`docs/hosts.md:40-55`) — a schema-derived form generator would reproduce that regression on day one.
Schema is retained as a *drift check* on the renderer, not as the renderer.

---

## 2. What each primary source actually does

### 2.1 paseo — plugin contract, and how a client UI bundle reaches the app

**Two bundles per plugin, compiled by the daemon.** A paseo plugin is a directory with a
`paseo-plugin.json` manifest (`packages/server/src/server/plugins/manifest.ts:7`,
`:25-37`, `:41-47`) whose entry points are `index.client.ts(x)` and/or `index.server.ts(x)`
(`compiler-build.ts:425-434`). `[S]` The manifest itself carries **no** client-bundle path and no
renderer declaration; entry discovery is by filename.

`compilePlugin` esbuilds each target into a JS *string* (`compiler-build.ts:407-423`) and
`compileDirectoryPlugin` returns `{ clientBundle, serverBundle, manifest }` (`:456-468`). `[S]` The
client target externalises `react`, `react/jsx-runtime`, `react-native`, `zod`,
`@tanstack/react-query` and the plugin SDK specifiers (`:380-391`); the app then injects exactly
those as a runtime when it evaluates the bundle (`packages/app/src/plugins/evaluate.ts:1-16`,
`runPluginClientBundle` at `:149`). `[S]` A build-time "runtime boundary" esbuild plugin forbids a
client bundle from importing a server-only module and vice versa, by lexical path
(`compiler-build.ts:130-135`, error text at `:100-105`).

**How the bundle gets to the client.** `[S]` The client sends
`plugin.catalog.get.request` with `cachedClientBundles: [{ id, clientBundleHash }]` and the daemon
answers `plugin.catalog.get.response` with `clientBundle` (omitted when the hash already matches
client-side) plus `clientBundleHash` (`packages/protocol/src/messages.ts:1653-1660`,
`:7641-7656`). `[S]` The app persists bundles in a content-addressed store — filename
`<id>.<sha256>.js`, hash re-verified on load, unverifiable files treated as cache misses and
"never executable code" (`packages/app/src/plugins/client-bundles/store.ts:14-55`) — backed by
IndexedDB keyed per host (`index.web.ts:20-61`). `[S]` The daemon keeps
`clientBundleHash` on its own plugin record (`runtime.ts:1320-1321`).

**The plugin contract the bundle receives.** `[S]`
`PluginClientContribution = (client: PluginClientContext) => PluginCleanup`
(`client/contracts.ts:285`). `PluginClientContext` is a bag of `add*` registrars — screens, sidebar
items/views, agent/workspace panels, file panels, composer items, composer pills, header buttons,
command-center items, slash commands, themes, timeline transformers and timeline renderers — each
returning a cleanup (`client/contracts.ts:236-283`). Server-side RPC and subscriptions are declared
as Zod contracts with a name regex `^[a-z][a-z0-9._-]*$` (`rpc.ts:46-53`, `:72-78`), and
`client.subscribe()` re-subscribes after a reconnect and releases on plugin stop
(`client/contracts.ts:277-282`; `rpc.ts:143-177`).

**The one part worth copying.** `[S]` `PluginTimelineRendererContribution` is
`{ kind: string; version: number; schema: ZodType; Component: ComponentType<...> }`
(`client/contracts.ts:364-369`), registered through `addTimelineRenderer` (`:268-270`), and the app
resolves a rendered item by `candidate.kind === item.itemKind && candidate.version === item.version`
(`packages/app/src/plugins/timeline/view.tsx:51`). `[S]` The plugin-authored item that travels to
the client is `{ type: "plugin", id?, kind, version, data }`
(`packages/plugin/src/contracts.ts:124-132`), and on the wire `data` is
`JsonWireValueSchema` (`messages.ts:859-866`). `[I]` This is the clean separation PiSwitch wants:
*the plugin names its item and ships the renderer; the host routes opaque JSON and renders by key.*

**paseo has no "block the agent and ask" primitive.** `[S]` Paseo's user-facing ask is the
provider-level permission pair `permission_requested` / `permission_resolved` on the agent stream
(`packages/protocol/src/agent-types.ts:484-496`), i.e. ACP-derived, not a plugin API. `[I]` Nothing
in `PluginClientContext` or the RPC/subscription contract blocks an agent turn on a human answer;
plugins contribute *surfaces*, not *questions*. So paseo is a strong source for renderer
registration and a weak source for the interaction lifecycle.

### 2.2 rpiv-ask-user-question — a remote-answerable question that already ships

**The stability policy is the SDK spec, already written.** `[S]` `events.ts:4-19`: channel names are
immutable; payload changes are append-only with optional new fields; a breaking change needs a new
channel (`rpiv:ask-user:prompt.v2`), never a `version` field; payloads must be JSON-safe — "no
Set/Map/Date/class instances — payloads must survive JSON serialization when listeners forward them
across process or network boundaries"; naming is `rpiv:<package-or-tool>:<phase>`.

**Channels.** `[S]`

| Direction | Channel | Payload |
|---|---|---|
| out | `rpiv:ask-user:prompt` (`events.ts:22`) | `{ questions[], toolCallId? }` (`:24-31`); each option ships only `hasPreview: boolean`, content deliberately not shipped (`:64-69`) |
| out | `rpiv:ask-user:blocked` (`:38`) | `{ active, toolCallId? }`, `true` while awaiting, `false` in a `finally` (`:40-48`) |
| in | `rpiv:ask-user:answer` (`:90`) | `{ toolCallId, requestId?, answers?[], globalNote?, cancel? }` (`:92-103`); the *only* inbound event (`:72-75`) |
| out | `rpiv:ask-user:answer-result` (`:122`) | `{ ok, code?, reason?, requestId?, toolCallId? }` (`:133-143`); reject codes `not_found \| invalid_payload \| invalid_answer \| unsupported_host` (`:124-131`) |

`[S]` `requestId` exists so an emitter can pair verdicts with attempts, because there is deliberately
no callback in the payload — "payloads must survive JSON serialization" (`:87-89`, `:95-96`).

**The gate is one function, shared by both windows.** `[S]` `OpenQuestionnaire` holds at most one
result; `settle()` returns `false` if already settled, otherwise delivers to the mounted dialog's
`done` if there is one and to a pre-mount `answeredEarly` promise otherwise
(`answer-channel.ts:20-53`). `[S]` The dialog's own completion path goes through the same gate:
`done: (result) => open.settle(result)` (`ask-user-question.ts:267`, comment at `:266`), and mounting
races the early-answer promise (`:401-414`). `[S]` `attach()` only happens at mount, so an answer
accepted before the dialog exists closes the dialog on sight (`:40-43`, `:254-260`).

**`unsupported_host` — and it does *not* fire in TUI mode.** `[S]` The refusal is a single branch:
`if (target.host === "rpc") return reply("unsupported_host", ...)`
(`answer-channel.ts:91`). `[S]` `host` is set from `viaRpc` when the questionnaire opens —
`const viaRpc = (ctx as { mode?: string }).mode === "rpc" && hasDialogUI(ctx.ui)` and
`answers.open(toolCallId, typed.questions, viaRpc ? "rpc" : "tui")`
(`ask-user-question.ts:537`, `:540`) — plus one late reclassification: if `ctx.ui.custom()` resolves
`undefined`, `open.host = "rpc"` before the dialog walker takes over (`:428-431`).

> **Confirmed for our model.** `[S]` `ctx.mode` is `"tui"`, `"rpc"`, `"json"` or `"print"`
> (`docs/extensions.md:1171-1173`). `[I]` An extension loaded into a *terminal* pi has
> `ctx.mode === "tui"`, so `viaRpc` is `false`, `host` stays `"tui"`, and the `unsupported_host`
> branch at `answer-channel.ts:91` is unreachable. The late reclassification at
> `ask-user-question.ts:428-431` needs `ctx.ui.custom()` to resolve `undefined`, which is documented
> as an RPC-mode behaviour (`docs/rpc-extension-ui.md:16`) and is what the fallback exists for
> (`rpc-fallback.ts:1-12`). **In the TUI-attach model the external answer path is already
> authoritative** — nothing in the fork has to change to enable it. `[S]` The plugin's own doc says
> the same: in an RPC/ACP host "the questionnaire runs in an RPC host's own dialogs, which cannot be
> answered here" (`docs/tool-schema.md:206`), and the host table distinguishes "Interactive
> terminal" (full overlay) from "RPC / ACP host" (native select/input walker)
> (`docs/hosts.md:8-12`).

**Validation is the plugin's, and it is strict.** `[S]` `resolveExternalAnswer` is pure over
`(questions, payload)`; `invalid_payload` is a wrong shape/type, `invalid_answer` is well-formed but
does not fit; "strict by design: the contract can be relaxed later without breaking emitters, never
tightened" (`tool/external-answer.ts:18-33`). `[S]` It rejects an unanswered question, a duplicate
`questionIndex`, an out-of-range index, a repeated option index, blank text, and single-select
carrying both options and text (`:51-72`, `:95-124`); notes are trimmed and dropped when blank
(`:12-16`, `:108-109`). `[S]` The reason for all-or-nothing: "a partially applied answer would reach
the model indistinguishable from one the user gave" (`events.ts:82-85`; `docs/tool-schema.md:194-197`).

**The blocked bracket is documented as the remote-mirror signal.** `[S]` `{ active: true }` before the
dialog opens and `{ active: false }` in a `finally` "when it closes for any reason", explicitly so
"a remote mirror learns a question was answered elsewhere" (`docs/tool-schema.md:148-152`; emitted at
`ask-user-question.ts:383` and `:437`, and for the RPC walker at `:76-92`).

**Emission order.** `[S]` `execute()` opens the questionnaire, then emits `prompt`, then runs the
dialog (`ask-user-question.ts:538-545`) — so the wire order is `prompt` → `blocked{true}` → …
→ `blocked{false}`, and an emitter may answer straight from its `prompt` listener
(`docs/tool-schema.md:191-192`).

**It is already a published, browser-safe import.** `[S]` `package.json` exports `.` → `index.ts` and
`./events` → `events.ts`. `[S]` `events.ts` has no imports at all — only `const` channel strings and
interfaces — while `index.ts` imports the TUI graph and the extension factory
(`index.ts:19-22`, `:57-60`). `[S]` "Everything here imports from the `/events` subpath"
(`docs/tool-schema.md:126-128`). `[I]` Therefore the web renderer package can share the exact payload
types with the plugin without pulling `pi-tui` into the browser: import
`@juicesharp/rpiv-ask-user-question/events`, never `.`.

**Scale of the mechanism (measured, `wc -l`):** `events.ts` 143, `answer-channel.ts` 109,
`tool/external-answer.ts` 125 — 377 lines total for a fully remote-answerable, first-answer-wins,
strictly-validated question.

### 2.3 pi — what the host gives an extension, and where it stops

**`pi.events` is a bare, untyped, in-process bus.** `[S]` The interface is
`emit(channel: string, data: unknown): void; on(channel, handler: (data: unknown) => void): () => void`
(`src/core/event-bus.ts:3-6`), backed by a Node `EventEmitter` (`:1`, `:12-33`) with handler errors
caught and logged (`:19-25`). `[S]` The docs are three lines and no more: "Shared event bus for
communication between extensions" (`docs/extensions.md:1982-1989`). `[S]` Every extension loaded by
one loader gets a closure over the *same* bus instance (`loader.ts:537-562`), and the loader mints
one bus if the caller does not pass one (`:723`). `[S]` A `ResourceLoader` likewise defaults to a
fresh bus (`core/resource-loader.ts:409-413`).

`[I]` Two consequences for the SDK. **(a)** `pi.events` is a *sufficient* carrier — a second
extension (`packages/extension`) can subscribe to a plugin's channel today with no host change — but
it is *unguaranteed*: no schema, no delivery receipt, `unknown` payloads, and a throwing handler is
swallowed into `reportError`. The SDK must therefore wrap it with types and validate at the boundary
rather than relying on the bus. **(b)** The bus is per-loader, not per-process, and the plugin's own
docs confirm the user-visible consequence: "the bus is per session: questions asked inside a
`/lanes` workflow child run on that child's own bus, so an emitter on the parent session's bus
cannot see or answer them" (`docs/tool-schema.md:208-209`).

**`registerMessageRenderer` / `registerEntryRenderer` are terminal-only.** `[S]`
`pi.registerMessageRenderer(customType, renderer)` registers "a custom **TUI** renderer for custom
messages" (`docs/extensions.md:1822-1824`); `pi.registerEntryRenderer(customType, renderer)`
registers "a custom **TUI** renderer for custom entries … do not participate in LLM context"
(`:1862-1864`), and its example returns `pi-tui` `Box`/`Text` (`:1866-1880`). `[S]`
`pi.appendEntry(customType, data?)` persists extension data for that renderer (`:1683-1700`).
`[S]` `@earendil-works/pi-tui` is listed as the package for "TUI components for custom rendering"
(`:164`) and is host-provided (`:166-170`). `[I]` There is **no** web analog: a plugin cannot register
a renderer that a browser could mount, so a plugin's UI genuinely has to be written twice (TUI +
web) — a cost the ticket's "author effort" criterion must be honest about, and the reason the
renderer for the web must come from a separate package.

**`ctx.ui` dialogs, and `blockedKind`.** `[S]` `select`, `confirm`, `input`, `editor`, `notify`
(`docs/extensions.md:2838-2855`), plus timeouts with countdown (`:2857-2879`) and `AbortSignal`
cancellation (`:2881-2904`). `[S]` While a dialog waits, terminals with program status show pi
blocked "with the first line of the title as the message"; `confirm()` reports `"permission"`,
`select()`/`input()` report `"question"`, and `blockedKind` overrides with
`"permission" | "question" | "auth"` (`:2908-2916`).

**…and there is a generic "a dialog is open" event — with no payload and no answer.** `[S]`
`ui_prompt_start` / `ui_prompt_end` are "Notification-only lifecycle events for blocking user-facing
extension UI prompts", fired around `select`, `confirm`, `input`, `editor` **and `custom()`**, "so
host/status integrations can report 'waiting for user' instead of just 'running'". Nested/overlapping
prompts coalesce into one outer span; handlers are best-effort and not awaited
(`docs/extensions.md:697-713`). `[S]` At source: `wrapUIPromptContext` wraps all five methods
(`core/extensions/runner.ts:583-593`), emits `{ type: "ui_prompt_start", reason: "ui_prompt", kind,
title? }`, coalesces on `uiPromptDepth`, and dispatches via `queueMicrotask`
(`runner.ts:595-628`); the event types are `UIPromptKind = "select" | "confirm" | "input" | "editor" |
"custom"` with `title?: string` (`types.ts:1069-1085`).

> `[I]` This is the single most useful discovery for the recommendation. For `ctx.ui.custom()` — the
> path `rpiv` uses for its TUI dialog — `kind` is `"custom"` and **`title` is hardcoded `undefined`**
> (`runner.ts:591`). So pi already gives a *plugin-agnostic, mode-agnostic* "this pi is blocked on a
> human" signal that an extension can forward for **free, for any plugin, with no SDK adoption** —
> but it carries zero content and no way to answer. The SDK's job is therefore narrow and provable:
> carry the payload and the answer. The blocked *presence* can come from pi.

**`input` event and `source`.** `[S]` `pi.on("input", …)` fires after extension commands but before
skill/template expansion, with `event.text`, `event.images`, `event.source`
`"interactive"` (typed) | `"rpc"` (API) | `"extension"` (via `sendUserMessage`), and
`event.streamingBehavior` `"steer" | "followUp" | undefined`; it can `continue`, `transform` or
`handled` (`docs/extensions.md:1112-1159`). `[S]` `pi.sendUserMessage(content, options?)` injects a
user-role message, with `deliverAs: "steer" | "followUp"` and `expandPromptTemplates`
(`:1651-1681`); extension commands are only checked for it when `expandPromptTemplates: true`
(`:1117`).

`[I]` For PiSwitch this is the **origin-tag seam the map already assumed**: a web-sent prompt
arrives as `source: "extension"`, a terminal one as `"interactive"`. It is *not* sufficient on its
own — it tells the extension a message was injected but not that *pi-switch* injected it — which is
why the wire protocol ticket is right to keep an explicit origin field.

**`ctx.hasUI` / `ctx.mode` guard the plugin itself.** `[S]` `ctx.hasUI` is `true` in TUI and RPC,
`false` in print and JSON mode; the plugin checks it and strips its tool when there is no UI
(`ask-user-question.ts:520`, `docs/hosts.md:20-30`).

**pi's own precedent for "a dialog answered from a remote client" is a fixed four-method
subprotocol, RPC mode only.** `[S]` In RPC mode `select`/`confirm`/`input`/`editor` emit an
`extension_ui_request` on stdout with a unique `id` and block until an `extension_ui_response` with
the matching `id` arrives on stdin; fire-and-forget methods (`notify`, `setStatus`, …) expect no
reply; a `timeout` on the request auto-resolves agent-side (`docs/rpc-extension-ui.md:3-10`,
`:27-95`). `[S]` `custom()` returns `undefined` in RPC mode, and several TUI-only methods are no-ops
(`:12-25`). `[S]` "`ctx.mode` is `"rpc"` and `ctx.hasUI` is `true` in RPC mode … Use
`ctx.mode === "tui"` to guard TUI-specific features like `custom()`" (`:25`).

> `[I]` This rules out a tempting shortcut and should be recorded as settled: in the TUI-attach
> model pi-switch **cannot** answer `ctx.ui.*` remotely, because that request/response subprotocol
> only exists on the stdio of a `pi --mode rpc` child (`rpc-extension-ui.md:3-8`), and in TUI mode
> the dialog is owned by the terminal renderer (`extensions.md:1173`). The method set is also fixed
> at four, so a plugin with a richer question could not express it. The SDK must be an
> extension-to-extension channel, which is exactly the path `rpiv` already took.

### 2.4 hapi — how it shows a pending question on the web

**hapi runs pi as an RPC child and materialises an extension into it.** `[S]` Launch args are
`['--mode', 'rpc', '--extension', extensionPath]` (`cli/src/pi/runPi.ts:255`), with a comment noting
"Pi only runs as `pi --mode rpc` with piped stdio" (`:204`). `[S]` The extension source is kept as a
**plain-JS string constant** and written to disk at launch, because Bun-compiled builds cannot be
read by the child (`hapiExtension.ts:25-39`). `[S]` It gates its MCP peer tools behind
`await ctx.ui.confirm('Allow HAPI peer tool?', approvalMessage)` inside a `tool_call` hook and
returns `{ block: true }` on refusal (`:106-119`).

**The bridge: dialogs are disguised as tool calls.** `[S]` `PiExtensionUiHandler.handle()` routes
`select|confirm|input|editor` to `registerPending` and drops `setStatus`/`setWidget`/
`set_editor_text` as "not exposed by the HAPI transport" (`extensionUiHandler.ts:151-178`). `[S]`
Each pending request gets a synthetic tool name — `'PiExtensionConfirm'` for `confirm`, otherwise
`'request_user_input'` (`:63-65`) — and is published twice: as an `agentMessage` of
`type: 'tool-call'` with `callId: request.id`, and into `agentState.requests[id]`
(`:213-232`). `[S]` Non-`confirm` requests are reshaped into a `questions: [{ id, header, question,
required, multiple, options[] }]` payload, with `inputType: 'editor'`/`prefill` folded in
(`:67-96`).

**Answer path.** `[S]` The client POSTs
`/api/sessions/:id/permissions/:requestId/approve` with
`{ mode?, allowTools?, decision?, answers? }`; `answers` accepts **two** shapes — flat
`Record<string, string[]>` (…AskUserQuestion) or nested `Record<string, { answers: string[] }>`
(`hub/src/web/routes/permissions.ts:12-28`, `:33-56`). `[S]` The handler 404s when
`agentState.requests[requestId]` is absent (`:53-56`). `[S]` On the CLI side the response is
re-validated and turned into exactly one `extension_ui_response`, with cancellation when the answer
does not fit (`extensionUiHandler.ts:235-267`), and completion moves the entry from `requests` to
`completedRequests` with `status: approved | denied | canceled` (`:269-311`).

**First-answer-wins is a side effect of the state map.** `[S]` The doc states it plainly: "Pending
requests are **not messages**: they live in `session.agentState.requests` (keyed by request id) and
move to `agentState.completedRequests` when resolved", and the client should "Render pending
`requests` as approval cards interleaved with the chat"; correlation uses `entry.toolCallId ??
requestId` but submission always uses `requestId` (`docs/api/client-contract/messages.md:248-277`).
`[I]` Because `complete()` deletes the id before publishing the response
(`extensionUiHandler.ts:269-274`), a second answer finds nothing and the route 404s — the loser is
told, definitively, for free.

**Id reuse is treated as a real hazard.** `[S]` A reused id is cancelled once and **tombstoned**
rather than replaced, "because reusing one could bind a delayed approval to a different dialog"
(`extensionUiHandler.ts:186-201`, tombstone set at `:138`).

**Timeouts are owned by the agent, and hapi races ahead of them.** `[S]` "Pi starts its dialog
timeout before the event reaches the HAPI process. Keep HAPI's cleanup timer ahead of that deadline
so a late browser response cannot race Pi's own timeout" — a margin of 10%, min 100 ms, max 5 s,
capped at 25% of a short timeout (`:36-61`), applied at `:204-210`; `editor` is exempt
(`:204`).

**The web side is a hardcoded name→component registry — the thing PiSwitch must not copy.** `[S]`
`web/src/components/ToolCard/views/_all.tsx` maps literal tool names to components:
`AskUserQuestion`, `CursorAskQuestion`, `ask_user_question` → `AskUserQuestionView`;
`request_user_input` → `RequestUserInputView` (`:97-104`, `:123-129`), with presentation metadata
keyed the same way (`knownTools.tsx:660-709`). `[I]` hapi's web therefore knows each plugin's tool
name by hand — acceptable when one team owns four clients and a dozen known tools, but precisely
the coupling the map forbids for `packages/server` and that a third-party plugin ecosystem cannot
sustain. Its *state map* (`requests`/`completedRequests`) and *id tombstoning* are worth copying;
its *renderer dispatch* is not.

**`localHandoff.ts` is not part of this path.** `[S]` It registers one `RPC_METHODS.HandoffLocal`
handler that sets an archive reason and exits the process (`cli/src/agent/localHandoff.ts:17-29`).
`[I]` It is a session-handoff control, unrelated to answering questions; the ticket's mention of it
is a red herring for this shape decision.

### 2.5 MCP elicitation as prior art — and pi does not support it

**The shape (from the ACP/MCP-derived client that hapi actually implements).** `[S]` AC
`elicitation/create` request carries `mode: 'form' | 'url'`, `message`, and `requestedSchema` — a JSON
Schema object `{ type: 'object', properties, required }`; the response is
`{ action: 'accept' | 'decline' | 'cancel', content }`
(`cli/src/agent/backends/acp/AcpSdkBackend.elicitation.test.ts:10-14`, `:31-45`); the client
advertises `elicitation: { form: {} }` as a capability and registers the handler only when enabled
(`AcpSdkBackend.ts:336-340`, `:349`); `url` mode and malformed requests are cancelled without calling
the handler (`…elicitation.test.ts:62-69`); pending requests are tracked in a set and settled once
(`AcpSdkBackend.ts:1218-1238`).

**pi neither implements it nor models it.** `[S]` `ClientCapabilities.elicitation` is an opaque
`Record<string, unknown>` with no request/response types (`packages/mcp/src/protocol/types.ts:38-44`).
`[S]` "With `2026-07-28` servers, pi answers their requests for the workspace roots, and fails tool
calls that ask for other input (elicitation or sampling), which pi does not support"
(`docs/mcp.md:115`). `[S]` The conformance suite records it as a known failure — "`elicitation-sep1034-client-defaults`: pi does not support elicitation" (`test/mcp-conformance/README.md:41`), and the
baseline lists all six `client-elicitation-*` checks failing (`baseline.json:127-139`); a second
scenario is explained the same way (`README.md:45`).

`[I]` Verdict: **useful precedent, not a viable mechanism.** The precedent is exactly candidate 1's
shape — *a schema plus a message, with `accept`/`decline`/`cancel` and no UI*. It is worth citing
because it independently converges on three of the properties this doc recommends: opaque JSON
`content` keyed by a form-shaped schema, an explicit tri-state outcome rather than a bare boolean,
and the client (not the server) owning the render. It is not viable because (a) pi cannot carry it,
and (b) its cost is precisely the cost candidate 1 imposes: the client must generate a form from a
schema, and an option-with-description-and-preview questionnaire is not expressible as a flat
property map without loss.

---

## 3. The three candidate shapes against the ticket's criteria

Criteria are the ticket's, verbatim in intent:

- **C1** works for a plugin inside a **TUI** pi, terminal keeps its native dialog, web is an
  *additional* window.
- **C2** first answer wins; the other window is told the interaction closed (`blocked{active:false}`).
- **C3** payloads survive JSON across two hops and back.
- **C4** server routes generically: no per-plugin code in `packages/server`.
- **C5** third-party author effort: lines of code, what they must ship, testable without a web UI.
- **C6** renderer discovered/loaded given "separate package + separate renderer package".

| | **A. Schema-driven `defineInteraction({kind, requestSchema, answerSchema})`** | **B. Typed bus + plugin renderer bundles (paseo model)** | **C. Formalized `rpiv` contract (typed, verbatim)** | **D. Envelope over `pi.events` + `kind`/`version` renderer registry** *(recommended)* |
|---|---|---|---|---|
| **C1 TUI + web** | `[I]` Yes mechanically — but the web form is *not* the terminal dialog; the two windows show different UIs for the same question. | `[I]` Yes: the plugin renders anywhere, so the web can match the TUI. | `[S]` **Yes, already shipping.** `ctx.mode === "tui"` → `host: "tui"` → external answers accepted (`ask-user-question.ts:537,540`; `answer-channel.ts:91`). | `[I]` Yes, and only D *proves* it for an arbitrary plugin, because the envelope never depends on `ctx.mode`. |
| **C2 first-answer-wins** | `[I]` Must be built: the plugin owns the answer gate, so the SDK adds nothing; the web's "closed" signal must be invented per plugin. | `[I]` Plugin-owned; paseo supplies no gate to copy (`agent-types.ts:484-496` is provider-level). | `[S]` **Solved.** One `settle()` gate for dialog and remote (`answer-channel.ts:46-52`); `blocked{active:false}` documented as the remote-mirror signal (`docs/tool-schema.md:148-152`); verdict codes tell the loser (`events.ts:124-131`). | `[S]` Reuses C's semantics as the *contract*: plugin owns the gate, verdict channel tells the loser, `ui_prompt_end` is an independent confirmation that the terminal dialog closed (`runner.ts:595-628` — `[I]` for that last hop). |
| **C3 JSON across two hops** | `[I]` Yes if the schema is JSON Schema; TypeBox is available to extensions and pi validates JSON Schema (`docs/extensions.md:161,174`). | `[S]` Yes, and it is *enforced* on the wire: `data: JsonWireValueSchema` (`messages.ts:865`), Zod `schema` per renderer (`client/contracts.ts:367`). | `[S]` Yes, by policy: "payloads must be JSON-safe … must survive JSON serialization when listeners forward them across process or network boundaries" (`events.ts:13-16`); no callbacks in payloads (`:87-89`). | `[S]` C's policy promoted to an SDK requirement, plus envelope-level validation (paseo's `JsonWireValueSchema` is the model, `messages.ts:865`). |
| **C4 server generic** | `[S]` Yes — a schema is plugin-agnostic data; nothing per-plugin anywhere. | `[S]` Yes for `packages/server` (it only compiles/caches/hashes, `runtime.ts:1320-1321`), **no** for the app: the app owns the injected runtime and the contribution collector (`evaluate.ts:1-16`). | `[S]` Yes for the server, **no** for `packages/extension`: it would have to hardcode `rpiv:*`. `[I]` Field names are plugin-specific (`AskUserAnswerEntry.optionIndexes`, …). | `[I]` Yes in both: the extension and server see only `{ interactionId, kind, version, payload }`. Per-plugin code exists solely in the separately-shipped renderer package. |
| **C5 author effort** | `[I]` Smallest: schemas only, no UI code. But the author cannot express the UI they designed (see the `rpiv` evidence: `rpc-fallback.ts:14-18`, `docs/hosts.md:40-55`). | `[S]` Largest: manifest (`manifest.ts:7,25-37`), entry files by convention (`compiler-build.ts:425-434`), a compiled client bundle, and a build that externalises `react`/`react-native`/`zod`/`tanstack` (`:380-391`). | `[S]` 377 measured lines for a full implementation (`wc -l` on `events.ts` 143 + `answer-channel.ts` 109 + `tool/external-answer.ts` 125). Testable without a web UI by emitting the events (`docs/tool-schema.md:160-186` is literally a test recipe). | `[I]` Small: implement three channel handlers (~C's shape, minus the questionnaire-specific validation if the plugin has none) plus a renderer React component in a separate package. |
| **C6 renderer discovery/loading** | `[I]` N/A — no renderer to discover; the UI is derived, which is the point and the problem. | `[S]` Solved but expensive: daemon-side esbuild → `clientBundle` string + SHA-256 → `plugin.catalog.get` diffed by `cachedClientBundles` → IndexedDB → evaluate with injected runtime (`compiler-build.ts:407-423`; `messages.ts:1653-1660,7641-7656`; `client-bundles/store.ts:14-55`, `index.web.ts:20-61`; `evaluate.ts:1-16`). | `[S]` Not addressed by the contract itself; it ships as one package whose `./events` is browser-safe (`package.json` exports; `events.ts` has no imports). `[I]` The renderer package must be a separate artifact, which the map already decided. | `[S]` Copies paseo's *registry* (`{kind, version, schema, Component}`, matched on `kind` + `version`: `client/contracts.ts:364-369`, `timeline/view.tsx:51`) and drops its *loading*: a static import registered at boot. `schema` is used only to fail closed on drift. |
| **Net** | Cheapest for the author, worst for the first consumer. | Best fidelity, out of scope for v1. | Correct semantics, insufficient generality. | Semantics from C, addressing from B, declaration from A, loading as the map decided. |

### Why not A, despite it being the most "generic"

`[S]` The first consumer's own fallback path is the controlled experiment. When `ctx.ui.custom()`
cannot render, `rpiv` walks the questions with native `select`/`input` and documents exactly what is
lost: "no side-by-side preview pane … no tab bar and no Submit review tab — one dialog per question
… **No notes.** Both note kinds … are terminal-only … Multi-select is a free-text input"
(`docs/hosts.md:40-55`; rationale at `rpc-fallback.ts:14-18`). `[I]` A schema-derived form generator
lands in the same place, so adopting A as the primary shape would ship the fork's *degraded* UI to
the web as its only UI. A is retained in D for its one real benefit: a machine-checkable declaration
that lets the web detect a payload it cannot render.

### Why not B, despite it matching the map's slogan

`[I]` "Write a plugin once and it is on your phone" is true in paseo because paseo's client is a
universal React Native app that can `eval` a bundle, and because the daemon has a filesystem and a
compile worker. PiSwitch's server "stores nothing on disk" and "holds no pi process" (map), and v1
ships a plain React SPA with the renderer package as a **static dependency** (map). Shipping B means
the extension would have to read a prebuilt bundle from the plugin package and push it as a string
over the socket, the server would have to relay and hash it, and the web would have to evaluate
third-party JS from a *no-auth* web hop — a trust decision the map has not made and which paseo pays
for with a hash-verified content-addressed store (`store.ts:14-55`). `[S]` paseo also does not solve
the blocking-question lifecycle at all (`agent-types.ts:484-496`), so B would still need C's
semantics bolted on. B's registry shape is adopted; B's loading machinery is deferred.

---

## 4. RECOMMENDATION

### 4.1 The shape

**D — a plugin-agnostic interaction envelope over `pi.events`, plugin-owned payload and gate,
`kind`/`version`-keyed renderers bundled statically in the web app.**

Three records, plus pi's existing blocked signal. Names are a follow-up decision (§4.3 #1); the
*fields* are the contract:

```ts
// plugin → host  (the question)
type InteractionRequest = {
  interactionId: string;      // opaque; minted by the plugin (see #2)
  kind: string;               // "<plugin-package>:<interaction-name>", e.g. "rpiv-ask-user:questionnaire"
  version: number;            // the plugin's payload version; renderer must match exactly
  payload: JsonValue;         // SDK-opaque. Only the plugin and its renderer know this.
};

// host → plugin  (the answer, from whichever window)
type InteractionAnswer = {
  interactionId: string;
  requestId?: string;         // caller-chosen, echoed on the verdict — rpiv's pattern
  answer: JsonValue;          // SDK-opaque
};

// plugin → host  (the verdict — one per attempt)
type InteractionResult = {
  interactionId: string;
  requestId?: string;
  ok: boolean;
  code?: string;              // plugin-defined; SDK treats it as opaque
  reason?: string;            // human-readable, for logs; "wording may change" (events.ts:137-138)
};
```

Invariants the SDK owns (each traceable):

1. **The envelope is the only thing the extension, server and protocol validate.** `payload` and
   `answer` are `JsonValue` and nothing else. `[S]` This mirrors how `rpiv` already splits
   responsibility: the channel routes, the plugin validates (`answer-channel.ts:88-96`), and it
   mirrors paseo's `JsonWireValueSchema` on the wire (`messages.ts:865`).
2. **`kind` + `version` name the renderer; `schema` is a drift check, not a UI source.** `[S]`
   paseo's `{ kind, version, schema, Component }` matched on `kind` + `version`
   (`client/contracts.ts:364-369`; `timeline/view.tsx:51`).
3. **First answer wins is the plugin's job, not the server's.** The plugin's `settle()` is the only
   authority; the SDK's contract is that every attempt gets exactly one verdict, and a losing web
   answer gets `ok: false`. `[S]` Verbatim from `rpiv`: one gate for both sources
   (`answer-channel.ts:46-52`), "every attempt gets one verdict" (`events.ts:87-89`,
   `docs/tool-schema.md:198-206`). `[I]` Rationale: the server cannot know the terminal answered,
   and must not become the source of truth for it.
4. **Blocked presence is not the SDK's to invent.** `[S]` pi already emits
   `ui_prompt_start`/`ui_prompt_end` around `select`/`confirm`/`input`/`editor`/`custom`, coalesced
   into one outer span (`docs/extensions.md:697-713`; `runner.ts:583-628`). `[I]` The extension should
   forward it as the generic "this pi is waiting on a human" signal for *any* plugin, and use the
   SDK's own lifecycle record only for the interaction's identity and payload. `[S]` Note the gap it
   does not close: for `custom()` the title is `undefined` (`runner.ts:591`) and it says nothing about
   *what* is being asked.
5. **Containment: the bus is per-loader.** `[S]` `pi.events` is created per `ResourceLoader` unless a
   caller passes one (`resource-loader.ts:409-413`; `loader.ts:723`), and the plugin documents the
   consequence for `/lanes` children (`docs/tool-schema.md:208-209`). `[I]` The SDK must state which
   bus it binds — see the open question in §5.

### 4.2 The trade-offs that drove it

- **Generality is bought at the envelope, not at the payload.** `[I]` The moment the SDK describes a
  question's *shape* it becomes candidate A and starts losing fields; the moment it names a plugin's
  channel it becomes candidate C and gains a per-plugin case in the extension. Keeping exactly
  `{ interactionId, kind, version }` plus opaque JSON is the smallest surface that is both generic
  and renderable.
- **Fidelity is bought by shipping a renderer.** `[I]` D's honesty is that a plugin writes its web
  UI; there is no free lunch in pi, because pi's own renderer APIs are terminal-only
  (`docs/extensions.md:1821-1880`) and there is no web hook. The payoff is that the web shows what
  the plugin intended, including the questionnaire's previews and notes that the generic walker
  loses (`docs/hosts.md:40-55`).
- **The server stays dumb.** `[I]` D gives `packages/server` three frames and a `Map` — no schema
  registry, no compiler, no bundle store. That is the only shape that survives the map's "server
  stores nothing" and "no per-plugin code in `packages/server`" together.
- **First-answer-wins is proven, not designed.** `[S]` `rpiv`'s single gate, the `blocked{active}`
  bracket and the verdict codes already implement C2 and are already exercised by its tests;
  hapi independently converges on the same "pending map + tombstoned id" discipline
  (`extensionUiHandler.ts:186-201`, `:269-311`). `[I]` D adopts an invariant with two independent
  implementations rather than inventing one.
- **Cheap author path.** `[S]` 377 lines is the measured cost of the richest consumer's
  implementation, most of it its own strict validation; a simpler plugin needs a `emit` and an `on`.
  `[I]` Testing without a web UI is possible by emitting the answer event directly — `rpiv`
  documents that recipe as public API (`docs/tool-schema.md:160-186`).

### 4.3 Follow-up decisions this shape forces

Each of these is a *decision*, not a research question; none is answered here.

1. **Channel naming and frame placement.** One envelope channel vs four; whether the interaction
   frames ride the wire protocol's generic request/response envelope or get their own `interaction`
   kind; whether `blocked` presence is a separate frame. Constraint from the map: protocol types
   live in `packages/protocol`; the wire ticket already reserved "a slot for interaction records"
   (issue #4). `[S]` The precedent to weigh: `rpiv` chose four flat channels with the phase in the
   name and explicitly forbade a `version` field (`events.ts:6-12`, `:18`), while paseo uses one
   message family with `type` literals plus a `version` number *per renderer kind*
   (`messages.ts:859-866`). `[I]` These are incompatible conventions and one must win.
2. **Id minting.** `[S]` `rpiv` needs no minting — the id is pi's `toolCallId`, "always set"
   (`events.ts:26-31`; `ask-user-question.ts:540`). A generic plugin has no such id. `[S]` pi's own
   dialog subprotocol has the agent mint "a unique `id`" (`rpc-extension-ui.md:29`); hapi tombstones
   reused ids because reuse "could bind a delayed approval to a different dialog"
   (`extensionUiHandler.ts:186-201`). Options: plugin mints via an SDK helper (`crypto.randomUUID`,
   available since Node built-ins are importable, `docs/extensions.md:184`) vs. host mints via a
   round-trip. `[I]` Plugin-minted avoids a round-trip; the cost is that the SDK must define duplicate
   handling (reject-while-open vs tombstone) and a `kind`-namespacing rule.
3. **Renderer discovery and loading for the separate renderer package.** `[S]` Precedent
   `{ kind, version, schema, Component }` (`client/contracts.ts:364-369`). Open: does the renderer
   package export one registry array, or N side-effect registrations? How does the web decide it
   cannot render a `kind` (a generic "unsupported interaction" card, with `schema.safeParse` failing
   closed — `[S]` paseo's `view.tsx:51` selects on exact `kind` + `version`, so a version bump
   silently degrades)? Does the *plugin* advertise its `kind`/`version` to the extension so the web
   can warn before a question is asked, or does mismatch surface only when one arrives?
4. **TUI/web first-answer agreement, second-order.** `[S]` `rpiv` closes the terminal dialog through
   `settle()` → `deliver()` → the dialog's `done` (`answer-channel.ts:41-52`,
   `ask-user-question.ts:254-267`), and `ctx.ui.custom()`'s promise resolving then fires
   `ui_prompt_end` (`runner.ts:591-628`). Open: does the web learn of a terminal answer from the
   plugin's verdict frame, from `ui_prompt_end`, from the plugin's own `blocked` bracket, or all
   three — and how are those deduplicated so a mirrored card does not flicker or double-dismiss? The
   map flags the mirror-image question too: what the *terminal* shows when the web answers.
5. **Where validation lives.** `[S]` `rpiv`'s validator is exported but **not** in the package's
   `exports` map (only `.` and `./events`), so the web renderer package cannot import
   `resolveExternalAnswer` today without importing the TUI graph. Open: does the fork add a
   browser-safe `./answer` subpath, does the renderer duplicate validation, or does the SDK gain an
   optional `answerSchema`? `[I]` This is the one place candidate A's idea genuinely earns its keep,
   and it is a one-line decision either way.
6. **What the SDK does *not* do.** Whether the SDK also carries previews, notes, or attachments is
   per-plugin payload content under D — but the fork must decide whether the web shows them, since
   `[S]` the prompt payload ships only `hasPreview: boolean` and the content "deliberately not
   shipped … so listeners forwarding across a network stay cheap" (`docs/tool-schema.md:145-146`,
   `events.ts:67-69`). A new optional field is allowed by the append-only policy
   (`events.ts:7-8`); a side request needs a new frame.

---

## 5. Open questions

1. **Which bus does the extension bind?** `[S]` `pi.events` is per-`ResourceLoader`
   (`resource-loader.ts:409-413`), and `rpiv` documents that a `/lanes` child's questions are
   invisible to the parent's bus (`docs/tool-schema.md:208-209`). `[I]` If the pi-switch extension
   loads once per process, do questions asked in a child lane reach the web at all? Untested here.
2. **Does `ui_prompt_start` fire for `ctx.ui.custom()` in *every* presentation path `rpiv` uses?**
   `[S]` `rpiv` mounts inline in the editor slot or as a stacked overlay depending on what else is on
   screen (`ask-user-question.ts:418-426`, `:250-253`). `[S]` The wrapper is on `custom()` itself
   (`runner.ts:591`), so the event should fire once per call regardless — but the overlay-vs-inline
   selection happens *inside* the factory, and nothing was run to confirm the span's timing.
   **Missing evidence: an observed trace.** *Not verified by execution.*
3. **Does anything else in pi already consume `rpiv`'s inbound channel?** `[S]` The docs invite "a
   pane supervisor, a phone or web bridge, a test harness" to emit it (`events.ts:73-75`,
   `docs/tool-schema.md:156-158`). `[I]` If another bridge is attached, first-answer-wins arbitrates
   correctly, but two bridges may both render.
4. **How does a plugin know a web client is attached?** `[S]` `rpiv` has no such concept; the contract
   is deliberately attach-agnostic. `[I]` If the fork wants to hide "answer from the web" affordances
   when nothing is attached, the SDK needs a presence signal — which the map assigns to the
   instance-lifecycle ticket, not to this one.
5. **Does the SDK need an expiry?** `[S]` pi auto-resolves a timed dialog agent-side with a default
   value, and "the client does not need to track timeouts" (`docs/rpc-extension-ui.md:10`;
   return values at `docs/extensions.md:2876-2879`); hapi nevertheless races that deadline from the
   outside, starting its own cleanup timer before publishing the request
   (`extensionUiHandler.ts:36-61`, `:204-210`) — i.e. two clocks already exist.
   `[I]` A third clock in the SDK would be a bug factory; unanswered is probably correct, since
   lifecycle is live-only and the terminal dialog is the real deadline. Not resolved.
6. **Package boundaries.** `[S]` The map names `packages/sdk` and `packages/protocol` separately, and
   the fork ships as `packages/ask-user-question`. `[I]` Whether the SDK's envelope types live in
   `packages/sdk` or are re-exported from `packages/protocol` (so the web can import them without
   depending on an extension-side package) is undecided and affects every other decision above.

---

## Contradictions and missing evidence

- **`pi.events` scope: "shared" vs "per session".** `[S]` The API is documented as a "Shared event bus
  for communication between extensions" with no scope qualifier (`docs/extensions.md:1982-1989`) and
  the loader wires one instance to every extension it loads (`loader.ts:537-562`). `[S]` Separately,
  the loader creates a fresh bus when none is passed (`:723`), `ResourceLoader` defaults to its own
  (`resource-loader.ts:409-413`), and `rpiv`'s own doc says the bus is per session
  (`docs/tool-schema.md:208-209`). These are consistent only if one loader == one session — which
  `[S]` `createAgentSessionServices` implies, since it constructs a `DefaultResourceLoader` without an
  `eventBus` (`core/agent-session-services.ts:148-153`). **`[I]` I did not run a `/lanes` child to
  confirm.** Treat "per session" as documented-but-not-observed.
- **hapi's web has an `ask_user_question` renderer that pi cannot reach.** `[S]`
  `views/_all.tsx:101,127` maps `ask_user_question` → `AskUserQuestionView`. `[S]` But hapi runs pi
  as `--mode rpc` (`runPi.ts:255`), and in that mode `rpiv` sets `host: "rpc"`
  (`ask-user-question.ts:537,540`), takes the native-dialog walker, and refuses external answers with
  `unsupported_host` (`answer-channel.ts:91`). `[I]` So that registry entry is for Claude Code's
  tool of the same name, not for pi's. Recorded because it is exactly the kind of collision a
  `kind`-namespaced registry must prevent — and because it is a live example of name-based dispatch
  failing quietly.
- **Preview content: shipped or not?** `[S]` `events.ts:67-69` and `docs/tool-schema.md:145-146` say
  the prompt payload ships only `hasPreview`. `[S]` But the *answer* path does carry preview text
  forward: `resolveExternalAnswer` attaches `option.preview` to the resolved answer
  (`tool/external-answer.ts:123-124`). `[I]` Not a contradiction — preview lives in the internal
  `QuestionData`, not the event payload — but a reader of the events contract alone would conclude
  the web can never show a preview. It cannot, from that payload; it would need a new field or a side
  request (§4.3 #6).
- **No evidence found for:** any pi hook that lets an extension *answer* another extension's
  `ctx.ui` dialog; any pi API that renders terminal UI in a browser; any paseo plugin API that blocks
  an agent turn on a human answer; any MCP elicitation support in pi. Absence of evidence in the
  files read — not proof of absence.

---

## Sources

Read on disk at these checkouts. `pi` docs are the first-party docs shipped in
`/root/clone/pi/packages/coding-agent/docs/`.

| Repo | Path prefix | Roles |
|---|---|---|
| pi | `/root/clone/pi` | `packages/coding-agent/docs/{extensions,rpc-extension-ui,mcp}.md`, `packages/coding-agent/src/core/{event-bus.ts,resource-loader.ts,agent-session-services.ts}`, `src/core/extensions/{loader,runner,types}.ts`, `packages/mcp/src/protocol/types.ts`, `test/mcp-conformance/` |
| rpiv | `/root/clone/rpiv-mono/packages/rpiv-ask-user-question` | `events.ts`, `answer-channel.ts`, `tool/external-answer.ts`, `ask-user-question.ts`, `rpc-fallback.ts`, `index.ts`, `package.json`, `docs/{tool-schema,hosts}.md` |
| paseo | `/root/clone/paseo` | `packages/plugin/src/{contracts,index,rpc}.ts`, `packages/plugin/src/client/{contracts,index}.ts`, `packages/protocol/src/{messages,agent-types}.ts`, `packages/server/src/server/plugins/{manifest,compiler-build,runtime}.ts`, `packages/app/src/plugins/{evaluate.ts,timeline/view.tsx,client-bundles/*}` |
| hapi | `/root/clone/hapi` | `cli/src/pi/{hapiExtension,extensionUiHandler,runPi,types,localHandoff}.ts`, `cli/src/agent/backends/acp/AcpSdkBackend*.ts`, `hub/src/web/routes/permissions.ts`, `web/src/components/ToolCard/{views/_all.tsx,knownTools.tsx}`, `docs/api/client-contract/messages.md` |
