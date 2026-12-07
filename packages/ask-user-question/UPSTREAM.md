# Upstream

This package is a hard fork of `@juicesharp/rpiv-ask-user-question`.

| | |
| --- | --- |
| Source repo | https://github.com/juicesharp/rpiv-mono |
| Path | `packages/rpiv-ask-user-question` |
| Version | `2.16.0` (`v2.16.0-2-g7c669d08`) |
| Commit | `7c669d0837cd08497dc34c53a7a17fdfa1a949ee` ("chore(deps): build and test against Pi 1.6.1", 2026-11-26) |
| Forked | 2026-12-07 |
| Fork version | `3.0.0` |

## Why a hard fork, not a dependency

The questionnaire is the flagship PiSwitch hand-off, so it has to be answerable
from either window and it has to keep working with no PiSwitch extension loaded.
Both requirements reach into code that upstream owns end to end:

- `execute()` gains a second answer source (the SDK) that races the terminal
  dialog, and the first-answer-wins gate has to name which window settled it.
- The option payload the web draws carries the preview markdown inline, where
  the `rpiv:*` events deliberately ship only a `hasPreview` flag.
- A browser-safe subpath (`./answer`) has to exist, so a web renderer can read
  the answer shape and reuse the same resolver the terminal path uses.

Upstream cannot take those changes without becoming a PiSwitch-aware package, and
this fork cannot wait for it. The divergence is structural: `execute()`'s answer
source and the gate's `source` are ours.

## What is kept verbatim

Everything the fork does not own, so upstream fixes stay portable:

- the TUI dialog (`state/`, `view/`), its previews, notes and collapse behaviour
- the RPC dialog walker (`rpc-fallback.ts`) and the presentation rules
- the answer funnel and its strict all-or-nothing validation
  (`tool/external-answer.ts`), the response envelope, the transcript renderers
- the i18n bridge and the `locales/` catalogue
- the `rpiv:*` event contract (`events.ts`), unchanged: existing listeners keep
  working, and the SDK path is additive next to it

Formatting is also kept verbatim — tabs, semicolons, explicit `.ts` import
specifiers and the flat layout — so a cherry-picked upstream fix applies without
a whitespace war. It reads differently from the rest of the monorepo on purpose;
do not reformat this package to match.

Inherited identifiers are deliberately unchanged so an existing install keeps its
settings and its listeners: the config directory `rpiv-ask-user-question`, the
i18n namespace, the `rpiv:*` channels, and the `Symbol.for` registry key hosts
use to declare allocated rows.

## What the fork adds

- `remote-answer.ts` — the SDK ask: payload, `validate` backed by
  `resolveExternalAnswer`, and the close the plugin owes the web.
- `answer.ts` — the browser-safe subpath: payload/answer schemas and the shared
  resolver, importable from a web renderer with no pi, terminal or filesystem in
  its graph.
- `answer-channel.ts` — `OpenQuestionnaire.settle()` records the window that won.
