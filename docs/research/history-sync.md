# History sync: how a session's transcript reaches the web UI

**Ticket:** [PiSwitch #3 — History sync](https://github.com/2017fighting/pi-switch/issues/3) (wayfinder:research)
**Branch:** `research/history-sync` · **Status:** research complete, recommendation at [§6](#6-recommendation)
**Question:** the server stores nothing on disk and instances are live-only. When the web UI opens an
instance, how does the transcript get there, and how large is "the transcript" really?

Conventions used below:

- **[source]** — a fact stated by a primary source (pi source/docs, Bun docs, the reference repos) or a
  number produced by a command quoted here. The citation is `path:line`, or a URL + the exact fetch
  command for web docs.
- **[inference]** — my own reasoning from those sources. Not a quote.
- Every measurement names the directory, the file count, and the command. Raw JSON outputs are committed
  under `docs/research/data/` so each number can be checked without re-running anything.

---

## 0. Corpus and reproduction

Measured on this machine, 2026-12-07.

| What | Value | How |
|---|---|---|
| Default pi session dir | `~/.pi/agent/sessions` | [source] `docs/session-format.md:11` |
| Project dirs directly under it (`--<path>--`) | **158** | `ls ~/.pi/agent/sessions \| wc -l` |
| `*.jsonl` files anywhere under it | **2006** | `find ~/.pi/agent/sessions -name '*.jsonl' \| wc -l` |
| Files that are actual pi sessions (first record is `{"type":"session"…}`) | **1910** | script filter, see below |
| … top-level sessions `<root>/--<path>--/<ts>_<id>.jsonl` | **1504** (1,240,411,594 B) | **primary corpus** |
| … nested subagent run sessions `<root>/--<path>--/<session-stem>/<runId>/run-0/session.jsonl` | **406** (183,179,561 B) | reported separately |
| Excluded: subagent *artifact* transcripts under `<root>/--<path>--/subagent-artifacts/` | 96 | different schema, first record is `{"version":1,"recordType":"message",…}` |

- **[source]** The top-level layout is the documented one: `~/.pi/agent/sessions/--<path>--/<timestamp>_<session-id>.jsonl` (`docs/session-format.md:8-12`).
- **[inference]** The nested `…/<session-stem>/<runId>/run-0/session.jsonl` files are subagent runs: each
  carries `parentSession` pointing at the top-level file that spawned it, and they never appear as a
  terminal `pi` a human is driving — so they are not attachable PiSwitch instances. They are still real
  pi sessions and are measured separately for completeness (`docs/research/data/sessions-nested.json`).
- **[inference]** Corpus caveats: one machine, one user's workload, all sessions closed (nothing here
  measures what an *in-flight* session looks like at the moment a browser connects).
- **The directory is live.** Other pi processes on this box were appending while I measured. The 1,504
  top-level session files were byte-identical across two runs two minutes apart, so §1 is stable; one
  nested subagent session grew ~90 KB between runs, which is why the nested total above is quoted from
  the committed snapshot (`docs/research/data/sessions-nested.json`) rather than repeated.

Commands (scripts committed):

```bash
python3 docs/research/scripts/measure-sessions.py    ~/.pi/agent/sessions --group top    > docs/research/data/sessions-top.json
python3 docs/research/scripts/measure-sessions.py    ~/.pi/agent/sessions --group nested > docs/research/data/sessions-nested.json
python3 docs/research/scripts/measure-stream-costs.py ~/.pi/agent/sessions --group top    > docs/research/data/stream-costs-top.json
python3 docs/research/scripts/measure-compression.py  ~/.pi/agent/sessions --group top    > docs/research/data/compression-top.json
```

All percentile functions are nearest-rank (`ceil(p/100*n)-1`). All byte counts are **UTF-8 bytes of the
serialized JSON**, never characters — an early version of these scripts counted characters and
under-reported sessions with CJK content by ~10% on the median; that is fixed in the committed scripts.

---

## 1. Measured numbers

Everything in this section is the **1504 top-level pi sessions** (1.24 GB) unless stated otherwise.

### 1.1 Session file size

| n | min | p25 | **median** | p75 | **p90** | p95 | **p99** | max | mean | total |
|---|---|---|---|---|---|---|---|---|---|---|
| 1504 | 1,158 | 160,821 | **628,099** | 1,191,664 | **1,761,308** | 2,273,260 | **4,413,622** | **11,318,171** | 824,741.8 | 1,240,411,594 |

Read as: half the sessions are under ~0.6 MB, one in ten is over ~1.7 MB, one in a hundred is over
~4.4 MB, and the worst is 11.3 MB. The long tail is real, not a fluke of a few huge tools: p99 is 7× the
median.

### 1.2 Entries per session

| n | min | p25 | **median** | p75 | **p90** | p95 | **p99** | max | mean |
|---|---|---|---|---|---|---|---|---|---|
| 1504 | 5 | 52 | **161** | 309 | **468** | 626 | **1,093** | **3,502** | 220 |

How much of a session a given window covers:

| window | sessions fully contained | share |
|---|---|---|
| ≤ 50 entries | 369 | 24.5% |
| ≤ 100 entries | 577 | 38.4% |
| ≤ 200 entries | 838 | 55.7% |
| ≤ 500 entries | 1374 | 91.4% |
| ≤ 1000 entries | 1480 | 98.4% |

Note on counting: the table above counts JSONL lines, which includes the session header. pi's API counts
tree entries — `getEntries()` filters the header out (`src/core/session-manager.ts:1559-1561`) and
`getEntryCount()` returns `byId.size` (`:1550-1552`) — so protocol sizing should use **median 160, p90 467,
p99 1,092, max 3,501**.

**[inference]** A 50-entry page is not a toy: for a quarter of sessions it is the entire history, and
the median session is exhausted in 4 pages.

### 1.3 Where the bytes are

By session-entry type — raw bytes of each JSONL line, attributed to the line's `type`:

| entry type | count | bytes | share of all file bytes |
|---|---|---|---|
| `message` | 321,544 | 1,225,772,242 | 98.8% |
| `custom_message` | 1,458 | 7,563,626 | 0.61% |
| `custom` | 1,183 | 5,553,618 | 0.45% |
| `compaction` | 13 | 588,350 | 0.05% |
| `model_change` | 2,411 | 355,290 | 0.03% |
| `session` (header) | 1,504 | 223,344 | 0.02% |
| `thinking_level_change` | 1,622 | 214,803 | 0.02% |
| `context_edit` | 983 | 138,603 | 0.01% |
| `session_info` | 1 | 152 | ~0% |

By message role:

| role | count | bytes | share |
|---|---|---|---|
| `assistant` | 149,941 | 636,554,963 | 51.3% |
| `toolResult` | 164,954 | 536,539,628 | 43.3% |
| `system` | 1,245 | 46,094,647 | 3.7% |
| `user` | 5,324 | 6,484,493 | 0.52% |
| `bashExecution` | 80 | 98,511 | 0.008% |

By content block (bytes = length of `JSON.stringify(block)` in UTF-8):

| block type | count | bytes | share of all file bytes |
|---|---|---|---|
| `thinking` | 97,753 | 375,616,756 | **30.3%** |
| `text` | 213,185 | 369,652,398 | 29.8% |
| `toolCall` | 165,113 | 152,405,267 | 12.3% |
| `image` | 210 | 48,837,135 | 3.9% |

Facts that matter for a transport design:

- **Thinking is the single largest block type: 30% of every byte on disk.** A UI that renders thinking
  collapsibly still does not need it for first paint.
- **User-typed content is 0.52% of the log.** The transcript is almost entirely generated content.
- **`system` messages are 46.1 MB (3.7%) and are never rendered.** The first system message of a session
  (prompt sections + full tool declarations) is a median **34,713 B**, p90 69,297 B, max 110,599 B over
  the 1,066 sessions that have one. Pushing "the session" naively re-sends ~34 KB of prompt per session
  that no client displays.
- **Images barely compress.** 210 image blocks, 48,826,820 B of base64 total, median block 147,736 B,
  max 1,404,876 B (see §5.2 for the DEFLATE ratio).

### 1.4 Per-entry size distribution — the unit is not uniform

| n | min | p25 | **median** | p75 | **p90** | p95 | **p99** | max |
|---|---|---|---|---|---|---|---|---|
| 330,719 | 125 | 786 | **1,582** | 3,608 | **7,814** | 12,548 | **32,777** | **1,405,316** |

By role (raw entry bytes):

| role | n | median | p90 | p99 | max |
|---|---|---|---|---|---|
| `assistant` | 149,941 | 2,204 | 9,673 | 28,995 | 193,494 |
| `toolResult` | 164,954 | 1,177 | 5,896 | 29,554 | **1,405,316** |
| `user` | 5,324 | 234 | 3,111 | 13,021 | 185,537 |
| `system` | 1,245 | 33,427 | 68,758 | 87,546 | 110,599 |

Byte mass by entry size:

| entries ≥ | count | bytes | share of all entry bytes |
|---|---|---|---|
| 1,000 B | 218,199 | 1,174,545,503 | 94.7% |
| 8,000 B | 32,047 | 639,784,852 | **51.6%** |
| 64,000 B | 1,208 | 149,391,036 | 12.0% |
| 512,000 B | 29 | 19,951,811 | 1.6% |

**[inference]** "Send one entry per WebSocket frame" is not a safe chunking rule: a single tool result
reaches **1.4 MB**, which is larger than a reasonable frame budget and larger than the default
`socket.send` high-water mark on any implementation. Chunking must be by bytes, not by entry (§5.3).

### 1.5 Visible transcript vs raw entry log

Four render tiers, defined in `docs/research/scripts/measure-sessions.py` (the `TIERS` dict) and
re-stated here because the numbers are only meaningful with the definition:

- **full** — every renderable record (`user`, `assistant`, `toolResult`, `bashExecution`, `custom`),
  every block kept verbatim: thinking text, base64 image data, tool-call arguments, untruncated tool
  output.
- **no_thinking** — same, thinking blocks dropped.
- **capped_2k** — thinking and images dropped, tool-result text capped at 2048 chars, tool arguments kept.
- **minimal** — thinking and images dropped, tool arguments reduced to `{id, name}`, tool-result text
  capped at 2048 chars.

Each record is `{"i":entryId,"r":role,"t":entryTimestamp,"b":[blocks…]}` serialized compactly. Entry
types no UI renders (`session` header, `system` messages, `usage`, `custom`, `label`, `model_change`,
`thinking_level_change`, `context_edit`) are dropped in every tier.

| tier | median | p90 | p99 | max | median as % of raw file |
|---|---|---|---|---|---|
| raw file | 628,099 | 1,761,308 | 4,413,622 | 11,318,171 | 100% |
| full | 475,935 | 1,381,718 | 3,571,073 | 10,805,667 | 76.7% |
| no_thinking | 294,016 | 807,256 | 1,801,372 | 10,150,524 | 47.2% |
| capped_2k | 187,180 | 529,959 | 1,107,570 | 3,962,576 | 29.9% |
| **minimal** | **130,170** | **323,696** | 647,062 | 2,140,078 | **20.3%** |

**[inference]** The UI-visible payload is ~20% of the log at the median and ~27% at p90 — the other 80%
is thinking, images, tool arguments, system prompts and per-record wrapper overhead the browser never
draws. Any "send the session file" design pays for all of it.

### 1.6 Streaming increments: tails and pages

Cost of the *last N entries* (file order), raw log bytes vs **minimal** visible record bytes:

| window | raw median | raw p90 | visible median | visible p90 | visible p99 |
|---|---|---|---|---|---|
| last 10 | 20,035 | 50,800 | 6,418 | 11,673 | 18,873 |
| last 20 | 44,354 | 93,297 | 12,207 | 19,862 | 30,937 |
| last 50 | 119,912 | 253,199 | **28,948** | **43,538** | 66,083 |
| last 100 | 245,114 | 467,442 | 55,818 | 81,310 | 115,178 |
| last 200 | 440,590 | 843,754 | 100,202 | 149,790 | 192,355 |

Cost of one **page of 50 renderable records** at different positions in the file:

| page position | median | p75 | p90 | max |
|---|---|---|---|---|
| head (first 50) | 45,165 | 57,017 | 66,608 | 186,861 |
| middle | 30,103 | 38,987 | 49,043 | 186,861 |
| tail (last 50) | 28,948 | 36,053 | 43,538 | 186,861 |

**[inference]** A 50-record page costs a median ~29 KB and a p90 ~44 KB of *visible* payload. Pages are
cheap; what is expensive is the aggregate, and the tail of very long sessions.

### 1.7 Compression (raw DEFLATE, level 6 — what permessage-deflate would do)

`docs/research/scripts/measure-compression.py`; raw DEFLATE via
`zlib.compressobj(6, zlib.DEFLATED, -zlib.MAX_WBITS)`, matching RFC 7692 framing.

| payload | median raw | median deflated | p90 deflated | max deflated | median ratio |
|---|---|---|---|---|---|
| raw `.jsonl` file | 628,365 | **162,989** | 479,160 | 6,389,695 | **0.2775** |
| full_vis (all renderable blocks) | 476,144 | **133,280** | 401,091 | 6,290,600 | 0.2985 |
| no_think_vis | 294,157 | **83,676** | 241,332 | 6,143,205 | 0.3002 |
| minimal_vis | 130,336 | **40,739** | 101,848 | 693,978 | 0.3262 |
| tail50_vis (ring, images + tool args kept) | 59,023 | **16,883** | 39,026 | 1,128,476 | 0.3081 |
| tail50_min (ring, minimal tier) | 29,376 | **9,958** | 15,339 | 41,494 | 0.3539 |
| image block base64 (`data` field only) | 147,736 | — | — | — | **0.7133** |

- **[source]** hapi's own code reports the same order of magnitude: "terminal streams and CLI sync JSON
  shrink by 70-99% through the relay tunnel" (`/root/clone/hapi/hub/src/web/wsCompression.ts:9`).
  My measured median is 72% (ratio 0.28) for whole session logs — consistent at the low end of that
  claim, and the max ratio 0.7121 shows image-heavy sessions land outside it.
- **[inference]** Compression does **not** rescue the tail: the worst session is 6.3 MB *after* DEFLATE.
  Images are the reason — base64 PNG data compresses by only ~29%.

### 1.8 Time on a poor link — arithmetic, not measurement

Seconds to transfer the measured payload at a given effective rate. **This is arithmetic on the numbers
above; the rates are my assumptions, clearly labelled as such, and nothing here was measured on a
network.**

| payload (median / p90 deflated) | @100 kbit/s | @500 kbit/s | @5 Mbit/s |
|---|---|---|---|
| tail-50 ring, minimal tier (9,958 / 15,339 B) | 0.80 s / 1.2 s | 0.16 s / 0.25 s | 0.02 s / 0.03 s |
| tail-50 ring, images + args kept (16,883 / 39,026 B) | 1.4 s / 3.1 s | 0.27 s / 0.62 s | 0.03 s / 0.06 s |
| whole transcript, minimal (40,739 / 101,848 B) | 3.3 s / 8.1 s | 0.65 s / 1.6 s | 0.07 s / 0.16 s |
| whole transcript, full (133,280 / 401,091 B) | 10.7 s / 32.1 s | 2.1 s / 6.4 s | 0.21 s / 0.64 s |
| worst case, full (6,290,600 B) | 503 s | 101 s | 10.1 s |

### 1.9 What the numbers actually say

1. **[inference] The ticket's premise is only half right, and the document should say so.** "Push
   everything on connect" is *not* slow at the median if the payload is the visible transcript: 133 KB
   deflated with everything, 41 KB with the minimal tier. The rejection is justified by the **tail and the
   reconnect path**, not the typical case: the full visible payload is 3.57 MB at p99 and 10.81 MB at max
   *before* compression, 6.29 MB at max after it, and every reconnect (laptop sleep, network change) would
   re-send it.
2. **[inference] The stronger argument against push-all is architectural, not bandwidth.** The server
   stores nothing. To push full history on connect it must *hold* full history per attached instance —
   i.e. the extension uploads the entire log at attach and the server keeps it in memory. A ring +
   pull-on-demand design keeps server memory bounded by the ring regardless of session length.
3. **[inference] A ring is cheap.** A 50-record tail is 29 KB median / 44 KB p90 in the minimal tier
   (10 KB / 15 KB deflated); keeping images and tool arguments takes it to 59 KB / 122 KB
   (17 KB / 39 KB deflated). It is the whole history for 24.5% of sessions.
4. **[inference] Paging is cheap and bounded.** 50-record pages are 29–45 KB median; the median session
   needs 4 pages total. There is no case in this corpus where paging recreates the push-all cost.

---

## 2. What a pi extension can read

### 2.1 The surface

**[source]** `ctx.sessionManager` is documented as "Read-only access to session state" with
`getCwd()`, `getSessionDir()`, `getSessionId()`, `getSessionFile()`, `getSessionName()`, `getHeader()`,
`getEntries()`, `getEntry()`, `getBranch()`, `getTree()`, `getLeafId()`, `getLeafEntry()`, `getLabel()`,
`buildContextEntries()`, and `buildSessionProjection()` — `packages/coding-agent/docs/extensions.md:1203-1214`.

The three calls a history server needs:

| call | what it returns | source |
|---|---|---|
| `getEntries()` | all session entries in append order, header excluded, **shallow copy** | `src/core/session-manager.ts:1559-1561` |
| `getBranch(fromId?)` | path from `fromId ?? leafId` to the root, in path order, all entry types | `src/core/session-manager.ts:1508-1519` |
| `getLeafId()` | current leaf entry id (or `null`) | `src/core/session-manager.ts:1443-1445` |
| `buildContextEntries()` | active branch with compaction applied (what the model sees) | `src/core/session-manager.ts:1525-1527` |
| `getTree()` | `{entry, children, label?, labelTimestamp?}[]`, roots first, children sorted by timestamp | `src/core/session-manager.ts:1568-1606`, node shape at `:199-207` |

So an extension **can** read the full entry tree, the active branch after compaction, and any single
entry by id. It cannot page: there is no `getEntriesSince(cursor)` and no range API.

### 2.2 What the surface costs

- **[source]** `getEntries()` returns `this.fileEntries.filter(e => e.type !== "session")` — a fresh array
  of references on every call (`src/core/session-manager.ts:1559-1561`). The file itself notes the cost
  elsewhere: `getSessionName()` "Reads fileEntries directly: the footer calls this on every frame, and
  getEntries() copies the whole session" (`src/core/session-manager.ts:1359-1360`), and `getEntryCount()`
  exists specifically to avoid it (`:1550-1552`).
- **[inference]** At the measured p99 of 1,092 tree entries and max 3,501, an O(n) copy is irrelevant per
  request (µs). It only matters if something calls it per animation frame — so: resolve history requests
  from the entry array, never per-frame.
- **[inference]** Because the returned array is append-ordered, a *tail window* computed by slicing it is
  the tail of the **log**, not of the active branch. After `/tree` navigation the last appended entries
  belong to the branch you just left. The corpus says this is rare (52/1504 sessions have any branch
  point; off-branch entries are 0.23% of all entries) but it is a correctness bug, not a rounding error —
  the tail must be taken from `getBranch(leafId)`.

### 2.3 What is not in the log: the in-flight message

- **[source]** A streaming assistant message has `stopReason: "pending"`, and "Pi does not persist
  `"pending"` assistant messages in session JSONL" (`docs/message-types.md:145`).
- **[inference]** Therefore `getEntries()` alone cannot answer "what is the model writing right now". A
  client that connects mid-stream needs the partial message from the live event stream (§4), not from
  session state.

### 2.4 pi's own RPC shapes — mirror them, do not invent

pi already defines a history protocol for out-of-process clients. It is the closest thing to a
specification for what PiSwitch needs, and the extension gets the same data in-process.

**`get_entries`** — [source] `docs/rpc-commands.md:689-717`:

> "Get all session entries in append order (excluding the session header). The session is an append-only
> tree of entries with stable ids, so an entry id works as a durable cursor: pass the last entry id you
> have seen as `since` to get only entries strictly after it, even across client restarts. Unlike
> `get_messages`, this includes pre-compaction history and abandoned branches."

```json
→ {"type": "get_entries", "since": "abc123"}
← {"type": "response", "command": "get_entries", "success": true,
   "data": { "entries": [ … ], "leafId": "def456" }}
```

Implementation confirms the semantics: linear scan for `since`, `entries.slice(sinceIndex + 1)`, error
`Entry not found: <id>` if the cursor is unknown, `leafId: sessionManager.getLeafId()` on every response
(`src/modes/rpc/rpc-mode.ts:645-656`). **There is no expiry** — the log is append-only, so a cursor stays
valid for the life of the process.

**`get_messages`** — [source] `docs/rpc-commands.md:188-204`, implemented as
`session.messages` (`src/modes/rpc/rpc-mode.ts:681-683`), which is `agent.state.messages`
(`src/core/agent-session.ts:1752-1754`) — the **live model-visible** list, not the log. **[source]** the
`get_entries` docs state the difference directly: "Unlike `get_messages`, this includes pre-compaction
history and abandoned branches" (`docs/rpc-commands.md:691`). **[inference]** So `get_messages` is the
wrong source for a UI transcript: it loses what compaction and `/tree` left behind, and it changes shape
under the user. Do not mirror it.

**`get_tree`** — [source] `docs/rpc-commands.md:719-745`: `{tree, leafId}` with nodes
`{entry, children, label?, labelTimestamp?}`; "The result is an array because navigation APIs can create
multiple roots". **[inference]** Only needed if the UI shows a branch picker; it duplicates every entry,
so it is the most expensive call in the set and should be opt-in, not part of connect.

### 2.5 Event coverage — the extension cannot see every append

**[source]** The extension event union is
`ProjectTrust | ResourcesDiscover | McpServersChange | Session | Context | ContextWithSystem | CacheWarmingDecision | BeforeProviderRequest | BeforeProviderHeaders | AfterProviderResponse | ProviderStream | BeforeAgentStart | AgentStart | AgentEnd | AgentBeforeSettle | AgentSettled | UIPromptStart | UIPromptEnd | TurnStart | TurnEnd | MessageStart | MessageUpdate | MessageEnd | ToolExecutionStart | ToolExecutionUpdate | ToolExecutionEnd | ModelSelect | ThinkingLevelSelect | UserBash | Input | ToolCall | ToolResult`
(`src/core/extensions/types.ts:1435-1467`).

**[source]** `entry_appended` exists only in the JSON/RPC wire stream ("An extension appended a custom
session entry through `pi.appendEntry()`", `docs/json.md:122`), and it is not in the extension event union.

**[inference]** Consequences for a "mirror the log 1:1" design:

- `message_start`/`message_end` fire for every message including user, assistant, tool-result and custom
  (`docs/extensions.md:756`), so messages are covered.
- `model_change`, `thinking_level_change`, `session_info` are observable through
  `model_select`/`thinking_level_select`/`session_info_changed` (`docs/extensions.md:933-970`, `:485-494`),
  but they are *different shapes*, and a mirror built from them is a reconstruction, not a copy.
- `label`, `context_edit`, and pi-internal `usage` entries have **no** dedicated extension event.
- The tool therefore cannot be "the extension keeps a byte-faithful copy of the log". It must either read
  `sessionManager` on demand or maintain a lossy projection. Reading on demand is simpler and is what the
  pull-on-demand shape does anyway.

---

## 3. How the references reconstruct on connect

### 3.1 hapi — request/response history + a resumable live channel

**[source]** History is a paginated REST read, live updates are SSE; the two are joined by a cursor.

- **Page sizes** (`/root/clone/hapi/docs/api/client-contract/pagination.md:31`, `:126-131`):
  `limit` 1–200, **default 50**; the web reference uses **200** for normal pages and **20** for the
  "first paint" page when re-entering a session; client keeps a `VISIBLE_WINDOW_SIZE` of 400 rows in
  tail mode and 600 in history mode.
- **Response** always carries the cursors for both directions plus `hasMore`
  (`pagination.md:44-60`): `{messages, page:{direction, limit, epoch, reset, nextBeforeSeq/At, nextAfterSeq/At, snapshotHeadSeq/At, hasMore}}`.
- **Epoch + reset** (`pagination.md:84-99`): a per-session monotonic counter bumped whenever history is
  rewritten (out-of-order insert, cancel, rewind, fork hydration). An `after` request with a stale epoch
  gets the latest page with `reset: true` and the client must throw its window away.
- **Resume verdict** (`docs/api/client-contract/sse.md:68-83`): the SSE handshake answers `resume: "ok"`
  (replay covers everything missed) or `"gap"` (the hub cannot prove continuity — *"events between the
  cursor and the ring's oldest entry were evicted"* — and the client does a full refetch).
- **Tail-sync loop** (`pagination.md:101-118`): cold start fetches `limit=20` latest; catch-up loops
  `after` pages of `limit=200` bounded by a captured `snapshotHead`, and **aborts if the cursor does not
  advance** (loop guard).

**[inference]** hapi needs `epoch`/`reset` because its store is a mutable projection (rows move when a
queued message is invoked; rewind rewrites history). pi's log is append-only (§2.4), so PiSwitch does not
need the epoch machinery — only the cursor and the leaf. That is a simplification, not a gap.

### 3.2 paseo — snapshot-then-delta with an explicit invalidation event

**[source]** `fetch_agent_timeline_request` / `_response`
(`/root/clone/paseo/packages/protocol/src/messages.ts:2150-2164` and `:5265-5290`):

```ts
// request
{ type: "fetch_agent_timeline_request", agentId, requestId,
  direction?: "tail" | "before" | "after",
  cursor?: { epoch: string, seq: number },
  limit?: number,               // 0 = all matching rows
  projection?: "projected" | "canonical" }

// response
{ type: "fetch_agent_timeline_response", payload: {
    agentId, direction, projection,
    epoch, reset: boolean, staleCursor: boolean, gap: boolean,
    window: { minSeq, maxSeq, nextSeq },
    startCursor, endCursor, hasOlder, hasNewer, entries, error }}
```

- **[source]** `agent.timeline.replacement` = `{agentId, epoch}` — emitted when history is *rewritten*
  (e.g. after a rewind, `packages/server/src/server/agent/agent-manager.ts:4503-4507`), and clients treat
  it as "discard and re-snapshot" (`packages/app/src/timeline/timeline-replacement.ts:8-13`).
- **[source]** The client contract is explicit that reconnect does **not** auto-fetch: *"Delivers live
  events only. After reconnect, subscription_restored precedes subsequent updates. History may have been
  missed; use refetch() to request the range you need. No history is fetched automatically. A replacement
  event invalidates the previous epoch."* (`packages/client/src/index.ts:366-374`).
- **[source]** The `attach` CLI is the shape PiSwitch wants: fetch the tail, print it, then subscribe —
  and on reconnect it prints `[Reconnected; live output resumed. Events may have been missed.]`
  (`packages/cli/src/commands/agent/attach.ts:131-160`).

### 3.3 What transfers (pattern only, not storage)

| pattern | from | take into PiSwitch? |
|---|---|---|
| History is a request/response page, live is a push stream | hapi, paseo | **Yes** |
| Small "first paint" page, larger normal pages | hapi (20 / 200) | Yes, in entries not rows |
| Cursor is a position pair/tuple, response returns both next cursors + `hasMore` | hapi | Yes — as `(entryId, leafId)` |
| Explicit "I cannot prove continuity" verdict → full refetch | hapi `gap`, paseo `gap` | Yes |
| Explicit invalidation event when history is *rewritten* | paseo `replacement` | **No** — pi's log is append-only; the only rewrite is a new session |
| Epoch counter on the store | hapi, paseo | **No** — same reason |
| Client keeps a bounded window and trims | hapi (400/600) | Yes |
| Transport-layer byte chunking with drain | paseo `ChunkedTransport` (`packages/protocol/src/chunked-transport.ts:11-58`) | Yes — see §5.3 |

---

## 4. Delta reconstruction for a client connecting mid-stream

**[source]** The wire form pi defines for streaming is delta-only:

> "Wire `message_update` records are delta-only. They omit the SDK event's cumulative `message` field and
> every `assistantMessageEvent.partial` snapshot so stream size remains linear."
> — `docs/json.md:70-72`

The nested event variants (`docs/json.md:74-89`): `start`, `text_start{contentIndex}`,
`text_delta{contentIndex,delta}`, `text_end{contentIndex,content}`, `thinking_start/delta/end`,
`toolcall_start{contentIndex,id,toolName}`, `toolcall_delta{contentIndex,delta}`,
`toolcall_end{contentIndex,toolCall}`, `done`, `error`. Guidance given there, verbatim: buffer deltas,
then **replace** with `text_end`/`thinking_end`/`toolcall_end` content, and replace the whole message
with `message_end.message` (`docs/json.md:92`). `message_end` is "the authoritative final message"
(`docs/json.md:68`).

**[source]** In-process, the extension event is *not* delta-only: `MessageUpdateEvent` is
`{type, message: AgentMessage, assistantMessageEvent: AssistantMessageEvent}`
(`src/core/extensions/types.ts:1111-1115`), populated directly from the agent event stream
(`src/core/agent-session.ts:1419-1423`), and `AssistantMessageEvent` variants each carry a cumulative
`partial: AssistantMessage` (`packages/ai/src/types.ts:856-866`).

**[inference]** This is the important asymmetry for PiSwitch:

1. The extension sees a **cumulative** partial on every update; its own transport budget would explode if
   it forwarded `event.message` (that is exactly why pi's JSON/RPC modes strip it). PiSwitch should copy
   pi's transform: forward `{type:"message_update", usage, assistantMessageEventWithoutPartial}`.
2. Because the extension always has the cumulative message, it can answer "give me the in-flight message"
   with no extra machinery: cache the latest `message_update.message` and serve it.
3. `message_update` is assistant-only. `message_start`/`message_end` fire for user, tool-result and custom
   messages too (`docs/extensions.md:756`), so a joining client needs two different snapshots:
   the persisted history (§2.4) **plus** the current partial **plus** any messages that started but have
   not ended.
4. Tool progress is a third channel: `tool_execution_start/update/end` carry `partialResult` and
   `durationMs` (`docs/json.md:101-112`); a client joining during a long `bash` call needs the last
   `tool_execution_update` replay, which is not in the log either.
5. What the client must do on `message_end`: replace its optimistic partial whole, per `docs/json.md:92`.
   Any delta-buffered copy is disposable state.

**[inference] Minimal record set to join mid-stream:**
`stream.snapshot { messageEntryId?, partial?: AgentMessage, runningTools: [{toolCallId, toolName, partialResult}] }`,
sent by the extension right after the client subscribes. Without it the client blanks the streaming row
until `message_end`.

---

## 5. Transport cost

### 5.1 What Bun actually does with permessage-deflate

**[source]** Bun's WebSocket docs (fetched with
`curl -sSL https://bun.com/docs/api/websockets -o bunws.html` on 2026-12-07; quoted text is from the
rendered page's *Compression* section):

- "Enable per-message compression with the `perMessageDeflate` parameter." — `perMessageDeflate: true` in
  `Bun.serve({websocket:{…}})`.
- "Bun then negotiates compression with clients that support it. **You choose per message whether to
  compress.** `ws.send()` and `ws.publish()` don't compress unless you pass `true` as the last argument.
  … Compression makes short messages larger, so pass `false` for those."
- "Clients that didn't negotiate compression always receive uncompressed messages."
- Per-direction config: `perMessageDeflate: { compress: "16KB", decompress: "shared" }` where `"shared"`
  is one compressor for all sockets reset per message, `"3KB"…"256KB"` is a per-socket compressor that
  keeps context across messages, `"dedicated"` = `"256KB"`, `"disable"`/`false` = never.
- "Disabling both directions disables the extension."
- `maxPayloadLength` defaults to 16 MB and "For compressed messages, the limit applies to the decompressed
  size."
- `Bun.serve` idle timeout defaults to 120 s. `ws.pause()/resume()` exist for inbound backpressure.

**[source]** hapi hit exactly the per-send opt-in trap and documents it in code:

> "Bun negotiates the permessage-deflate extension when `perMessageDeflate: true` is set on the serve
> options, but actually compressing a frame is still opt-in per send() call — and @socket.io/bun-engine
> (plus the voice proxies) call `ws.send(data)` without the flag, so nothing would ever be compressed.
> Wrapping send() turns the negotiated extension into actual wire compression."
> — `/root/clone/hapi/hub/src/web/wsCompression.ts:1-16`, wiring at
> `/root/clone/hapi/hub/src/web/server.ts:626-634`

**[inference]** PiSwitch must (a) set `perMessageDeflate` explicitly on the server, (b) pass `compress=true`
on history pages and history records, and (c) pass `false` on tiny live deltas — the Bun docs say
compression makes short messages larger, and a `text_delta` is by nature tiny.

### 5.2 Is compression enough on its own for a 2–10 MB transcript?

Measured (§1.7):

- A 2 MB log deflates to ~0.28 × 2 MB ≈ 560 KB; a 10 MB log to ≈ 2.8 MB. The worst raw file in the
  corpus is still 6,389,695 B **after** deflate, and the worst full visible payload is 6,290,600 B
  **after** deflate. On the 100 kbit/s assumption of §1.8 that is 7–500 s before a single pixel is drawn.
- The dominant incompressible component is images: base64 `data` compresses at ratio 0.7133 median
  (n=210). 48.8 MB of image payload across the corpus stays ~35 MB on the wire no matter what.
- Thinking (30% of the log) compresses *well* — that is a large part of why the raw-file ratio reaches
  0.28.

**[inference]** Compression is necessary and not sufficient. It makes a 50-record page ~10–17 KB, which is
fine on any link; it cannot make "push the whole session" fine on a bad link, and it does nothing about
the server having to *hold* the whole session to do so.

### 5.3 Natural chunking unit

Measured facts that constrain it: entry median 1,582 B, p90 7,814 B, p99 32,777 B, **max 1,405,316 B**
(§1.4). 52% of entry bytes live in entries ≥ 8 KB; 12% in entries ≥ 64 KB.

**[source]** Bun's `ServerWebSocket.send()` result codes (WebSocket docs, *Backpressure*): `-1` = enqueued
but there is backpressure; `0` = dropped (closed, or already above `backpressureLimit`); `1+` = bytes sent.
"After `-1`, Bun calls the `drain` handler once the buffered data has been written."

**[inference]** Recommended budget, derived from the measurements and not from a reference:

- **Chunk at 64 KiB.** That is 8× the p90 entry and 2× the p99 entry, so the overwhelming majority of
  records are one frame; the 1.4 MB worst case becomes ~22 frames.
- **Page by count *and* bytes**: `limit: 50` **and** `maxBytes: 262144` (256 KiB). Count-only limits
  (hapi's `limit=200`, paseo's `limit`) are fine when rows are uniform; here a single row can be 1.4 MB.
- **Stop on `send() === -1`, resume on `drain`.** Do not queue the whole transcript into the socket.
- **Never compress a frame under ~200 B** (live deltas); always compress history pages.

---

## 6. Recommendation

### 6.1 Shape: **pull-on-demand history + a small live ring for first paint** (the specific hybrid)

Not pure push, not pure pull.

```
extension (in pi)          server (Bun, memory only)         web client
    │                          │                              │
    │  live events ───────────►│ ring: last 50 renderable     │
    │                          │ records per instance         │
    │                          │                              │
    │                          │── instance.snapshot ────────►│ paint from ring
    │                          │   (sessionId, leafId,        │   (~29 KB, 10 KB deflated)
    │                          │    entryCount, records[],    │
    │                          │    oldestEntryId, complete)  │
    │                          │                              │
    │◄── history.page ─────────│◄── history.page ─────────────│ user scrolls up
    │    {beforeEntryId,       │    (relayed, requestId)      │
    │     limit, maxBytes}     │                              │
    │── {entries, leafId, ────►│─────────────────────────────►│ prepend, keep cursor
    │    hasOlder} ────────────│                              │
```

Why each piece:

- **Pull, because** the extension already has the only authoritative copy (`ctx.sessionManager`), the
  server must not hold full history (map constraint: stores nothing, live-only), and pi already defines
  the exact cursor semantics (`get_entries {since}` + `leafId`, §2.4).
- **Ring, because** a pull-only design paints nothing until a relayed round trip completes, and paints
  nothing at all while pi is blocked; the measured cost of the ring is small (median 29 KB / p90 44 KB in
  the minimal tier — 10 KB / 15 KB deflated — or 59 KB / 122 KB with images and tool arguments kept) and
  it is the *entire* history for 24.5% of sessions.
- **Bounded**, because the tail is where the cost lives: cap the ring at 50 records **and** 256 KiB.

### 6.2 Records it implies

Names are placeholders — wire-protocol naming belongs to **Wire protocol v1** (#4). What must survive is
the *fields*.

```jsonc
// server → client, on connect and after every reconnect. Never blocks on the extension.
{ "type": "instance.snapshot",
  "instanceId": "…",
  "sessionId": "01a23a07-…",        // pi session id; changes on /new /resume /fork
  "sessionFile": "/root/.pi/agent/sessions/--path--/…jsonl",
  "leafId": "def456",                // pi's current leaf
  "entryCount": 160,                 // getEntryCount(), not getEntries().length (header excluded)
  "complete": false,                 // true iff the ring reaches the session's first entry
  "oldestEntryId": "abc123",         // cursor for the first history.page
  "records": [ … ]                   // ring, oldest→newest, renderable records
}

// client → server → extension, relayed, correlated by requestId
{ "type": "history.page",
  "requestId": "r-1",
  "beforeEntryId": "abc123",         // exclusive, backward page (mutually exclusive with after)
  "afterEntryId": null,              // exclusive, forward page — reconnect catch-up
  "limit": 50,
  "maxBytes": 262144,
  "branch": "active" }               // "active" = walk parents from leafId

// extension → server → client
{ "type": "history.page",
  "requestId": "r-1",
  "entries": [ … ],                  // raw SessionEntry records, oldest→newest of the page
  "leafId": "def456",
  "hasOlder": true,
  "truncatedByBytes": false }

// live, extension → server → client. Each record carries the entry id it will persist as, so the
// client can detect a gap exactly like `since` would.
{ "type": "entry.appended", "entryId": "…", "parentId": "…", "entry": { … } }
{ "type": "message.partial", "entryId": null, "message": { … }, "assistantMessageEvent": { … } } // delta-only
{ "type": "stream.snapshot", "partial": { … }, "runningTools": [ … ] }  // answer to a join mid-stream
{ "type": "leaf.moved", "leafId": "…", "reason": "tree" }               // /tree navigation
{ "type": "session.changed", "sessionId": "…", "sessionFile": "…",
  "reason": "new" | "resume" | "fork" | "startup", "previousSessionFile": "…" }
```

Deliberate omissions:

- **No `epoch` / `generation`.** pi's log is append-only (`docs/rpc-commands.md:691`) — entries are never
  edited or deleted, and `context_edit` explicitly leaves the target entry unchanged in raw history
  (`docs/session-format.md:141`). The only invalidation is a *new session*, which `sessionId` already
  carries. hapi and paseo need epochs because their stores are mutable projections (§3.3).
- **No `reset: true` page.** Equivalent behaviour falls out of `session.changed`.
- **No `get_tree` on connect.** It duplicates every entry; it belongs to a branch-picker UI.

### 6.3 Edge cases

| situation | what happens | why / source |
|---|---|---|
| **Client connects mid-stream** | Server's ring already ends with the streaming record; the client then receives `stream.snapshot` from the extension (or waits for the next delta). `message.partial` deltas are applied per `contentIndex`; the authoritative `entry.appended` replaces the row whole. | Partial messages are not persisted (`docs/message-types.md:145`); `message_end` is authoritative (`docs/json.md:68-72`). The extension holds the cumulative message (`src/core/extensions/types.ts:1111-1115`). |
| **Compaction while attached** | Nothing to re-send. A `compaction` entry is appended and arrives as an ordinary `entry.appended`. Clients that collapse pre-compaction history re-render locally from `summary` + `firstKeptEntryId`. | "Compaction adds a summary and keeps recent messages. It does not delete the original session entries." (`docs/sessions.md:56`); `firstKeptEntryId` semantics at `docs/session-format.md:131`. |
| **`/new` or `/resume` inside pi** | Extension is torn down and rebound: `session_shutdown` (old runtime) then `session_start` with `reason: "new"\|"resume"` and `previousSessionFile`. On reconnect it emits `session.changed`; server clears the ring; client clears its window and re-paints from the new snapshot. | `docs/extensions.md:496-514` (verbatim: "Pi emits `session_shutdown` for the old extension instance, reloads and rebinds extensions for the new session, then emits `session_start`…"). The process, and therefore the PiSwitch instance id, is unchanged — session id and instance id are different things. |
| **`/fork` or `/clone`** | Same path as above with `reason: "fork"` (`docs/extensions.md:515-533`, `:601-611`). The new session's header carries `parentSession` pointing at the old file (`docs/session-format.md:72-75`) — surface it, it is the only record of the relationship the web UI can show. | New session = new `sessionId`; the old one may still be open in another pi. |
| **`/tree` navigation (leaf moves)** | Entries unchanged; only `leafId` moves. `session_tree` gives `{newLeafId, oldLeafId, summaryEntry}` (`docs/extensions.md:575-599`). Extension emits `leaf.moved`; the client re-renders the branch from entries it already holds, or pages back along the new branch if it does not. | Log is append-only; the branch is a parent-chain walk (`getBranch`, `src/core/session-manager.ts:1508-1519`). **This is why the tail must be `getBranch`-sliced, not a slice of `getEntries()`** (§2.2). |
| **Extension socket drops and returns** (laptop sleep) | Server keeps the instance but marks it stale; the client keeps its cache. On reattach the extension sends `session.changed` (only if the session changed) and then the ring is empty — `complete:false`, `oldestEntryId:null`. The client resumes from the last entry id it has via `history.page{afterEntryId}`; if the server cannot prove continuity it answers `complete:false` and the client restarts from the newest page. | Same shape as hapi's `resume: "ok" \| "gap"` (`docs/api/client-contract/sse.md:78-83`) and paseo's `gap` (`packages/protocol/src/messages.ts:5273-5276`). |
| **Client asks for an entry id the session never had** (post-`/new`) | Extension answers `unknown_cursor`; the client re-snapshots. Do not silently return the newest page. | Mirrors pi's `Entry not found: <id>` (`src/modes/rpc/rpc-mode.ts:650-652`). |
| **One record larger than the frame budget** | The 1.4 MB tool result is split into 64 KiB transport chunks (§5.3); the client reassembles before parse. | Measured max entry 1,405,316 B; Bun `maxPayloadLength` default 16 MB, but a single huge frame blocks the socket and defeats backpressure (`-1` / `drain`). |
| **Client is on a bad link and scrolls fast** | `history.page` is idempotent and cursor-driven; the client keeps ≥1 in-flight request per direction and drops stale responses by `requestId`. Page cap is 50 records / 256 KiB, so a slow client cannot be handed 6 MB. | §1.6 page costs; §1.8 arithmetic. |

### 6.4 Rejected alternatives

- **Push the whole transcript on connect.** Measured median 133 KB deflated with every renderable block —
  survivable. Rejected because (a) the tail is 3.57 MB at p99 and 6.29 MB deflated at max, (b) the server
  would have to hold full history per instance, contradicting "stores nothing", and (c) every reconnect
  re-sends it.
- **Pure pull-on-demand, no ring.** Rejected: the web shows an empty pane for one relayed round trip after
  connect, and shows nothing at all while pi is blocked or the extension is mid-restart. The ring's cost is
  bounded and small (§1.6).
- **Ring only, no pull.** Rejected: 75.5% of sessions have more than 50 entries and 44% more than 200; a
  ring cannot be "the transcript" without growing to the whole session, which is push-all again.
- **Mirror the log 1:1 from extension events.** Rejected: several entry types (`label`, `context_edit`,
  pi-internal `usage`) have no extension event (§2.5), so a mirror would silently diverge from
  `getEntries()`. Read on demand instead.

### 6.5 Evidence gaps and contradictions on the record

1. **The ticket's framing overshoots.** "Push everything on connect was rejected as likely too slow"
   holds for the tail, not the median (§1.9). Recorded rather than smoothed: the decision to pull is still
   correct, but for the memory/reconnect reasons, not because a typical transcript is unshippable.
2. **No live-attach measurement.** Every file measured is a closed session. What a session looks like at
   the moment a browser attaches (mid-run, partial message, running tools) cannot be measured from disk;
   §4 is therefore derived from docs and types, not from observed traffic.
3. **One machine.** 158 project dirs on one developer box. The p99 and max are one user's habits; the
   medians are probably representative, the tail is not guaranteed to be.
4. **Nested subagent sessions excluded from the primary corpus.** 406 files / 183 MB with their own
   distribution (median 365,188 B, median 80 entries). If subagent runs ever become attachable, add them
   back — the per-session numbers are smaller, the aggregate is larger.
5. **hapi's compression claim vs my measurement.** hapi says 70–99% shrink; I measure a median 72% on
   session logs with a max ratio of 0.71 (29% shrink) on image-heavy sessions. Both are true for their
   respective payloads; do not quote 70–99% for PiSwitch transcripts without the image caveat.
6. **Bun `perMessageDeflate` default.** Bun's client docs annotate `perMessageDeflate: false` with
   "default: true", while both hapi's code and Bun's own server example set the option explicitly. I did
   not find an authoritative statement for the server default, so the recommendation is to set it
   explicitly and never rely on a default.

### 6.6 Does not settle (owned by other tickets)

- Record names, envelope framing, and heartbeat/heartbeat-gap policy → **Wire protocol v1** (#4).
- Whether an instance id survives `/new` (the process does, the session does not) → **Instance identity** (#5).
- Where the ring lives and how it survives a Bun restart (it does not — instances are live-only) →
  **Server runtime boundary** (#7).
