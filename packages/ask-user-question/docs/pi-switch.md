# Answering from the PiSwitch web client

The questionnaire is the flagship PiSwitch hand-off: the model asks, and the
human answers in whichever window they are looking at. This page is the contract
for that second window.

## The two windows, one gate

`execute()` opens one `OpenQuestionnaire` and puts the question to both windows:

- **the terminal**, through the TUI dialog (or the RPC walker in an ACP host);
- **the web**, through `createPiSwitch(pi).interaction.ask(...)`.

Every answer — the dialog's own `done`, the inbound `rpiv:ask-user:answer`
event, and the browser's — goes through `OpenQuestionnaire.settle`, which takes
the first answer and refuses the rest. The window that answered is on record, so
the plugin's single `closed` reports both the resolution and its `source`
(`local` for the terminal, `remote` for the browser).

A browser answer is resolved by the same strict, all-or-nothing resolver the
terminal path uses (`resolveExternalAnswer`), wired in as the SDK ask's
`validate`. A payload that does not fit the questions is refused with the
resolver's own code and reason, and the questionnaire stays open for another
attempt.

## Payload and answer

The ask names the exact pair the web matches a renderer on:

| | |
| --- | --- |
| `kind` | `@piswitch/ask-user-question:questionnaire` |
| `version` | `1` |

The payload is the questions as authored. Unlike `rpiv:ask-user:prompt`, which
carries only `hasPreview` because its listeners forward payloads across process
boundaries, this payload carries the option's markdown `preview` **inline**: a
renderer has to draw it.

The answer is `{ answers, globalNote?, cancel? }`:

```ts
{
  answers: [
    {
      questionIndex: 0,
      optionIndexes: [1],   // 0-based, distinct; single-select takes at most one
      text: "…",           // custom answer; single-select takes this OR an option
      notes: "…",          // what the terminal's `n` key attaches
    },
  ],
  globalNote: "…",
  cancel: false,
}
```

`./answer` is the browser-safe subpath exporting these shapes and the resolver,
so a renderer draws, pre-checks and submits with the plugin's own definitions
rather than a copy that can drift:

```ts
import { answerSchema, questionnairePayloadSchema, readAnswer } from "@piswitch/ask-user-question/answer"
```

Building it for a browser target pulls in no pi, no pi-tui and no Node built-ins.

## With no PiSwitch extension loaded

The SDK's ask settles `unsupported` and nothing is closed, so the questionnaire
runs on the terminal path exactly as it did before the web window existed. A
session mode the extension cannot serve (`print`, `json`, `rpc`) settles
`unsupported_bus` the same way — and in an RPC host the question is not offered
to the web at all, because that walker answers from the host's own dialogs
without passing through the gate the web would have to dismiss.
