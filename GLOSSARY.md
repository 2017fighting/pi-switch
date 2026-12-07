# PiSwitch

PiSwitch gives one running **pi** a second window: a web client that mirrors the terminal session and can act on it from anywhere. This glossary fixes the words used across the extension, the server, the web client and the SDK.

## Topology

**Machine**:
The computer a **pi** runs on, identified by a stable id and shown by a human-chosen name. Machines group the **instances** they host.
_Avoid_: host, device, node

**cwd**:
The working directory a **pi** session is bound to, shown as a path with the home directory collapsed. Cwds group the **instances** that share them.
_Avoid_: workspace, project, folder

**Instance**:
One **pi** session binding as seen from the web: it comes into being when the pi-switch extension binds to a session and ends when that binding ends, and it is what the web client switches between. One terminal shows up as several instances over its life, one after another.
_Avoid_: session (that is pi's own word for the conversation), connection, peer

**Tree**:
The live nesting of **machines**, each holding **cwds**, each holding **instances**. The tree is what the web client navigates.
_Avoid_: list, sidebar, inventory

## Liveness

**Live**:
An **instance** whose extension is connected and heartbeating. Only live instances accept commands.
_Avoid_: online, active, connected

**Stale**:
An **instance** whose heartbeats have stopped but whose grace period has not run out. It stays in the **tree**, greyed and read-only, until it reconnects or is **gone**.
_Avoid_: offline, disconnected, unreachable

**Gone**:
An **instance** that has left the **tree** for good — its pi exited, replaced its session, or stayed **stale** past the grace period. Nothing about it survives on the server.
_Avoid_: dead, removed, closed

**Grace period**:
The time an **instance** spends **stale** before it is **gone**.
_Avoid_: timeout, lease

## Windows and people

**Terminal**:
The pi TUI running on the **machine**. One of the two windows on a session; always the owner of the conversation.
_Avoid_: local, TUI, CLI

**Web client**:
The browser app that mirrors **instances** and acts on them. The second window; attaches and detaches freely.
_Avoid_: frontend, UI, remote

**Client**:
Either window when the distinction does not matter.
_Avoid_: peer, endpoint

**Origin**:
Which window a user message came from — terminal, web, or extension — as shown in the transcript.
_Avoid_: source, channel

## Plugins

**Plugin**:
A pi extension other than pi-switch's own that needs the human — to ask a question, confirm a choice. It reaches the web through the **SDK**.
_Avoid_: third-party extension, integration

**Interaction**:
One question a **plugin** puts to the human, answerable from either window, with exactly one answer accepted.
_Avoid_: prompt, dialog, request, approval

**Renderer**:
The web-side component that draws one kind of **interaction**. Shipped with the plugin, loaded into the web client.
_Avoid_: view, component, UI bundle

**SDK**:
The small surface a **plugin** codes against to put an **interaction** to the human and receive the answer, without knowing which window answered.
_Avoid_: bridge, API (too broad)
