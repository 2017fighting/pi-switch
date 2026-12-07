# Timing research: when does an appended entry's id become observable to an extension?

**Ticket:** [PiSwitch #10 — Timing research](https://github.com/2017fighting/pi-switch/issues/10) (wayfinder:research)
**Branch:** `research/timing` · **Status:** measured; recommendation at [§5](#5-recommendation)
**Question:** the history design wants live records to carry the `entryId` they persist as (gap detection, paging cursors, on-demand fetch of thinking / oversized tool results). pi's `_handleAgentEvent` emits `message_end` to extensions *before* calling `sessionManager.appendMessage` (`agent-session.ts:1212` → `:1234` in the installed **v1.7.0**; identical order at `HEAD`/v1.8.0-804, `:1234` → `:1256`). So the premise is in doubt. **By execution**: at which hook, for which entry types, can an extension first observe the id of the entry a just-produced event will become?

Conventions: **[source]** — stated by pi source or docs, cited `path:line` (line numbers are **v1.7.0**, the binary the probe ran, unless marked HEAD). **[measured]** — produced by the probe, raw logs committed. **[inference]** — my reasoning. Every number is reproducible from `docs/research/timing/` (§1).

---

## 0. Answer

There are **two producers, with opposite answers**:

| producer | the entry id is observable… | evidence |
|---|---|---|
| **Agent-emitted messages** — `message_end` for `user`, `assistant`, `toolResult` (and `system`) | **NOT in the handler, NOT in a microtask. First visible at `setImmediate` / `setTimeout(0)`** — i.e. after the handler returns and `appendMessage` has run. | [measured] §3.1: 10/10 events across runs 1, 2, 4, 5 — leaf at handler = *previous* entry; leaf at `immediate` = this message's entry. [source] `agent-session.ts:1212` awaits `_emitExtensionEvent`, `:1234` then appends. |
| **Extension-API and session producers** — `pi.appendEntry`, `pi.sendMessage({customType})`, `pi.setThinkingLevel` → `thinking_level_select`, `/compact` → `session_compact`, `ctx.navigateTree` → `session_tree` | **synchronously, when the call resolves / inside the handler** — the entry is already the leaf. | [measured] §3.2: every sample, the leaf already equals the new entry at `after-call`/`handler`, and never changes across microtask/immediate/timeout. [source] `appendCustomMessageEntry` at `:2514` precedes `_emit` at `:2522`; `appendCompaction` at `:3021` precedes the `session_compact` emit at `:3032`. |

**[inference]** So the history design's "live records carry their `entryId`" is **achievable for every extension-initiated and session-level entry, and is one tick late for agent-emitted messages**. The fix is not an upstream accessor: an extension that needs the id of an agent message has only to **defer its emit to `setImmediate`** (or later), at which point `ctx.sessionManager.getLeafId()` *is* that message's entry — provided it checks that the leaf is still a child of the leaf it saw at `message_end` (aborts, replacement messages and parallel tool results can move it). `turn_end` already hands over the ids without any deferral (`event.messageEntryId`, `event.toolResultEntryIds`) for the assistant/toolResult pair, which covers the common case with zero timing assumptions.

One more finding, independent of timing, and a trap avoided: pi's **session stream** has an `entry_appended` record, but it fires **only for extension-appended and a few session-level entries** — `custom` (`pi.appendEntry`, `:899`), `custom_message` (`:1092`), and two other sites (`:1338`, `:3581`, cache warmer) — **not** on the main `appendMessage` path at `:1234`. Measured: across every RPC log, the only `entry_appended` records are the 3 `custom` entries; user/assistant/system/toolResult messages produce none (§3.3). So it cannot be the mirror's source for agent messages, and the history research's "no `entry_appended` in the extension union" is true of both unions, in different ways.

---

## 1. Setup and reproduction

| What | Value |
|---|---|
| Binary probed | the **installed** pi: `/root/.local/share/mise/installs/pi/latest/pi/pi` → `pi --version` = **1.7.0** |
| Source read | `/root/clone/pi` at `v1.8.0-804-g00ba0b04d` (HEAD). Every line number quoted here was checked against `git show v1.7.0:packages/coding-agent/src/core/agent-session.ts` and is identical in both unless marked. |
| Mode | `pi --mode rpc` with `-e docs/research/timing/extension.ts`, `--tools read`, `--model magpie/group/default --thinking low`, `--session-dir /tmp/piswitch-timing/sessions/runN`, `--no-extensions -e <provider ext>`. Isolated agent dir via `PI_CODING_AGENT_DIR=/tmp/piswitch-timing/agentN` (run 5: `agent5/settings.json` with `compaction.keepRecentTokens: 1`, so a tiny session is compactable). **The user's real config, sessions and credentials were not touched** (`agent5/auth.json` is 2 bytes, `{}`; provider came from the environment). |
| Why RPC, not `--mode json` | print/json mode awaits each supplied prompt and exits; `pi.sendUserMessage(..., {deliverAs:"followUp"})` is still in flight then. RPC lets the driver wait for `agent_settled`. Extension events are dispatched by the same `AgentSession._handleAgentEvent` in every mode. |
| Probe | `docs/research/timing/extension.ts` — one JSONL line per observation `{ t, seq, hook, role, where, leafId, count, tail, … }`, where `where ∈ {handler, after-call, after-navigate, microtask, immediate, timeout}`; `count = getEntries().length`; `tail = "<type>:<id>"` of the last entry. Deferred samples are scheduled **from inside the handler** and keep the live `ctx` alive (`getLeafId()` reads live state). At `session_shutdown` it dumps the full entry list so every id can be matched to its final entry. |
| Driver | `docs/research/timing/run-rpc.py` — sends, in order: `/timing-probe` (appendEntry, sendMessage, setThinkingLevel), `set_thinking_level`, `bash`, `compact`, `/timing-probe-send-user` (`pi.sendUserMessage` → a real model turn), `/timing-probe-tree` (`ctx.navigateTree`), then closes stdin. Records every stdout record to `*.rpc.jsonl`. |

Runs (all 2026-12-07):

| run | purpose | reached `agent_settled` | notable |
|---|---|---|---|
| run1, run2 | agent turn: system → user → assistant(+toolCall) → toolResult → assistant | yes | the canonical `message_end` sequence |
| run3 | resumed session (forked file), `pi.*` producers + tree | — | producers on an existing tree |
| run4 | RPC, fresh session: producers, thinking level, bash, compact (**failed**: "Nothing to compact (session too small)"), sendUserMessage, tree | yes | compaction threshold discovered |
| run5 | as run4 with `keepRecentTokens: 1` → **compaction succeeded** | yes | `session_compact` measured |

Reproduce:

```bash
export PISWITCH_TIMING_LOG=/tmp/piswitch-timing/run5.log.jsonl
python3 docs/research/timing/run-rpc.py "$(which pi)" docs/research/timing/extension.ts \
  /root/.pi/agent/npm/node_modules/@x-magpie/pi/src/index.ts /tmp/piswitch-timing/sessions/run5 \
  /tmp/piswitch-timing/run5.rpc.jsonl
```

Raw logs: `docs/research/timing/data/run{1..5}.log.jsonl` (probe) and `run{4,5}.rpc.jsonl` (RPC stream). 293 probe samples, 114 distinct producer events.

---

## 2. The code path, pinned

`AgentSession` subscribes to the agent once (`agent-session.ts:572` `this.agent.subscribe(this._handleAgentEvent)`) and, for every agent event, does **in this order**:

```ts
// agent-session.ts:1211-1236 (v1.7.0)
// Emit to extensions first, then notify public listeners.
await this._emitExtensionEvent(event);            // :1212  ← handlers run HERE
this._emit(event.type === "agent_end" ? … : event); // :1213  ← AgentSession listeners (RPC/JSON stream)
// Handle session persistence
if (event.type === "message_end") {               // :1216
  …
  entryId = this.sessionManager.appendMessage(event.message);   // :1234  ← the entry is born
  if (entryId) this._entryIdsByMessage.set(event.message, entryId); // :1236  ← private WeakMap (:482)
```

`_emitExtensionEvent` for `message_end` is `await this._extensionRunner.emitMessageEnd(…)` (`:1403-1405`), which awaits every handler. So **[source]**: inside an extension's `message_end` handler the entry does not exist yet; `getLeafId()` is the previous entry. This is the fact the cross-review flagged, and it is correct for this path.

What the review did not distinguish: this ordering applies **only to events routed through `_handleAgentEvent`**, i.e. agent-produced messages. Entries that the *extension itself* or the *session runtime* appends are written **before** their event is emitted:

| entry | appended at | event emitted at | id observable in handler? |
|---|---|---|---|
| `custom` (`pi.appendEntry`) | synchronously inside the call | none (no event) | **yes**, on return |
| `custom_message` (`pi.sendMessage({customType})`) | `:2514` `appendCustomMessageEntry` | `:2522` `this._emit({type:"message_end"})` | **yes** — and note this `message_end` goes to AgentSession listeners only, not the extension union |
| `thinking_level_change` | inside `setThinkingLevel` | `thinking_level_select` | **yes** (measured) |
| `compaction` | `:3021` `appendCompaction` | `:3032` `session_compact` with `compactionEntry` | **yes** (measured; the event even carries `compactionEntry.id`) |
| leaf move (`/tree`) | — (no append) | `session_tree` with `newLeafId` | **yes** — the event carries the id |
| `user`, `assistant`, `toolResult`, `system` messages | `:1234`, **after** the extension emit | `message_end` | **no** — one tick late |

**[source]** `_entryIdsByMessage` (`:482`) is `private readonly` and there is **no public accessor** on `AgentSession` or `ExtensionContext` that maps a message object to its entry id. The only ids an extension receives in-band are `turn_end.messageEntryId` / `turn_end.toolResultEntryIds` (`extension.ts` probe logs `event.messageEntryId`) and `session_compact.compactionEntry.id`.

---

## 3. Measured

### 3.1 Agent messages: the id is one tick late

For each `message_end` event, the probe sampled the leaf at `handler`, `microtask`, `immediate`, `timeout`. The entry the message *became* is read from the `session_shutdown` dump. Full table (count = `getEntries().length` at the sample):

| run | role | count@handler | leaf@handler is… | first sample whose leaf is this message's entry |
|---|---|---|---|---|
| run1 | user | 3 | the **system** message before it | `immediate` → `message:68fae4e9` |
| run1 | assistant | 4 | the user message before it | `immediate` → `message:f99d22c5` |
| run1 | toolResult | 5 | the assistant toolCall message before it | `immediate` → `message:356091a9` |
| run2 | user | 3 | system | `immediate` → `message:6889cf26` |
| run2 | assistant | 4 | user | `immediate` → `message:d2f14b3` |
| run2 | toolResult | 5 | assistant | `immediate` → `message:52ef3891` |
| run4 | user | 8 | system | `timeout` → `message:0f31eb13` |
| run4 | assistant | 9 | user | `immediate` → `message:d47ffd36` |
| run5 | user | 9 | system | `timeout` → `message:01285bb1` |
| run5 | assistant | 10 | user | `immediate` → `message:2433c07a` |

**[measured]** 10/10: never the leaf at `handler`, never at `microtask`, always by `immediate` (2 cases only at `timeout`, run4/run5 — `setImmediate` vs `setTimeout(0)` ordering flips under load; the *id* is the same). **[inference]** The microtask sample is the trap: `await this._emitExtensionEvent(event)` resolves, the handler's own `queueMicrotask` runs *before* the continuation that calls `appendMessage`, so a microtask-deferred read still sees the old leaf. `setImmediate` runs after that continuation. (The run4/run5 `timeout` cases are the user message emitted via `pi.sendUserMessage` while a run was starting — `setImmediate` can be starved by the run's own I/O; it is still the same tick-class, just not first.)

Raw excerpt, run5 assistant `message_end`:

```
{"seq":47,"where":"handler",  "count":10,"leafId":"01285bb1","tail":"message:01285bb1"}   ← the USER entry (#10)
{"seq":48,"where":"microtask", "count":10,"leafId":"01285bb1","tail":"message:01285bb1"}   ← still the user entry
{"seq":55,"where":"immediate", "count":11,"leafId":"2433c07a","tail":"message:2433c07a"}   ← the ASSISTANT entry (#11)
{"seq":59,"where":"timeout",   "count":11,"leafId":"2433c07a","tail":"message:2433c07a"}
```

and the final entry list from `session_shutdown`: `… 9 message:d29efa8a:system, 10 message:01285bb1:user, 11 message:2433c07a:assistant`.

### 3.2 Extension-API and session producers: the id is there when the call returns

Every sample for these hooks shows the leaf **already equal to the new entry** at the first sample, unchanged through `timeout`:

| producer | first sample | leaf already the new entry? | sample |
|---|---|---|---|
| `pi.appendEntry("piswitch-timing", …)` | `after-call` | yes (3/3) | run3/4/5: `tail = custom:<id>` at `after-call`, same id at `microtask`/`immediate`/`timeout` |
| `pi.sendMessage({customType})` | `after-call` | yes (3/3) | `tail = custom_message:9b8851ef` at every stage |
| `pi.setThinkingLevel("low")` | `after-call` + `thinking_level_select` handler | yes (3/3) | `thinking_level_select … where:"handler", leafId:"ea1dac31", tail:"thinking_level_change:ea1dac31"` |
| `compact` → `session_compact` | handler | yes (run5) | `{"hook":"session_compact","where":"handler","leafId":"8857f00e","tail":"compaction:8857f00e", …}` at handler, microtask, immediate, timeout alike; the event also carries `compactionEntryId` |
| `ctx.navigateTree` → `session_tree` | handler | yes — and the event carries `newLeafId` | `command:tree … "where":"after-navigate", "leafId":"d508c206", "targetId":"0f31eb13"` |

**[measured]** `setThinkingLevel` only emits when the level *changes* (run4: `low`→`medium` emitted; the probe's `low` when already `low` did not) — consistent with `docs/extensions.md` "emitted when the thinking level changes".

### 3.3 `entry_appended` exists on the session stream — but not for agent messages

The RPC stream recorded by the driver contains `entry_appended` records:

```
{"type":"entry_appended","entry":{"id":"d325fee0","type":"custom",…}}
```

**[measured]** Across *all* RPC logs (run1–run5), exactly **three** `entry_appended` records exist, all `type: "custom"` — one per `pi.appendEntry`. **No user, assistant, system or toolResult message ever produces one.**

**[source]** explains why: the record is emitted at five sites — `:533` (cache warmer), `:899` (`appendEntry`), `:1092` (loop over `appendCustomMessageEntry` results), `:1338`, `:3581` — and **not** at `:1234`, where agent messages are persisted. **[inference]** The session stream and the extension union have the same blind spot for agent messages in different clothing; `entry_appended` is useful for the entries the extension *cannot* otherwise see (`label`, `context_edit` — if they route through `:1338`/`:3581`), but it is not a general mirror.

---

## 4. What this means for the earlier corrections

- **The cross-review's point 5 was right about the mechanism and too broad in scope.** "An extension's `message_end` handler runs before pi persists the entry" is exactly true (`:1212` → `:1234`). But it applies to agent-emitted messages only; for every entry the extension or the session runtime appends, the id is available immediately, and for several of them *in the event itself* (`compactionEntry.id`, `newLeafId`, `turn_end.messageEntryId`).
- **My own earlier note on the map ("live records cannot carry their `entryId` as a matter of course") should read**: *agent-message* records cannot carry it **at `message_end`**; they can at `setImmediate`, with a leaf-parent check. Everything else already can.
- **The projection question (raw vs. minimal) is untouched by this research** and stays with **Wire protocol v1**.

---

## 5. Recommendation

For **Wire protocol v1**, in order of preference:

1. **Defer agent-message emits to the next macrotask.** In the `message_end` handler capture `leafBefore = getLeafId()`, schedule `setImmediate` **and** `setTimeout(0)`, read `leafAfter`; emit the record with `entryId = leafAfter` **iff** `leafAfter`'s parent is `leafBefore`. If the parent check fails (a parallel tool result landed first, a `/tree` move intervened, or the message was not persisted — an abort or a normalised-away replacement), fall back to a positional record without `entryId` and let `history.page` resolve it. **Never read the leaf in a microtask** — it is still the old entry. This needs nothing from upstream.
2. **Use the ids that arrive in-band where they exist.** `turn_end.{messageEntryId, toolResultEntryIds}` covers the assistant-then-toolResults pair — the bulk of a transcript — with zero deferral (measured: `messageEntryId "2433c07a"` = the assistant's entry). `session_compact.compactionEntry.id` and `session_tree.newLeafId` cover the rest of the session-level entries.
3. **`entry_appended` is not the mirror.** It fires for `custom`/`custom_message` and two other sites but **not** for agent messages (§3.3), and `ExtensionContext` exposes no `AgentSession` object anyway (`types.ts:353-378` in v1.7.0: `ui`, `mode`, `hasUI`, `cwd`, `sessionManager`, `modelRegistry`, …, no `session`). Rule it out now rather than spike it.
4. **An upstream accessor is a nice-to-have, not the plan.** A `getEntryIdForMessage()` (or `entry_appended` on `:1234`) would remove the deferral dance and is a small, well-scoped ask. Raise it only if the parent-check scheme proves fragile under parallel tools (§6 #3).

---

## 6. Open questions and evidence gaps

1. **Parallel tool results (now the top gap).** Not exercised. With `N` concurrent `toolResult`s, several `message_end`s fire before their appends; a deferred leaf may belong to a sibling. The parent-check in recommendation 1 handles it by falling back to positional; **untested, and it is the one case that could force the upstream ask**.
3. **`setImmediate` vs `setTimeout(0)` ordering under load** flipped in run4/run5 (user message emitted via `sendUserMessage` as a run was starting). The id was identical; only the first-observable sample moved. A deferral scheme must not assume `setImmediate` is always first — read the leaf in both, or simply in `setTimeout(0)`.
4. **`message_end` replacement.** An extension handler may return a replacement message (`emitMessageEnd` → `_replaceMessageInPlace`, `:1403-1420`); the persisted entry is the *replacement*. Ids are unaffected (the entry is appended once, after), but a mirror must render the replacement — it already does if it reads `message_end`'s event message.
5. **One binary, one machine, five runs.** 1.7.0 only. The ordering is pinned by source in both 1.7.0 and HEAD and is unlikely to change silently, but a `/to-spec` test should assert it once against the running pi rather than trust this document.
6. **Child-lane buses.** Not touched here; still owned by **SDK contract**.

---

## 7. Files

- `docs/research/timing/extension.ts` — the probe (throwaway instrumentation, not product code).
- `docs/research/timing/run-rpc.py` — the RPC driver.
- `docs/research/timing/data/run{1..5}.log.jsonl`, `run{4,5}.rpc.jsonl` — raw samples.
