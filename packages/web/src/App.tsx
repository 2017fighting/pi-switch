import {
  ChunkAssembler,
  HISTORY_PAGE_LIMIT,
  HISTORY_PAGE_MAX_BYTES,
  encodeFrame,
  readIncoming,
  type ClientFrame,
  type CompletionList,
  type CompletionResults,
  type HistoryBlobFrame,
  type HistoryBlobPart,
  type HistoryPageErrorFrame,
  type HistoryPageFrame,
  type InstanceSnapshot,
  type InteractionClosedRecord,
  type InteractionRequestRecord,
  type InteractionResultRecord,
  type InstanceView,
  type ResAbort,
  type ResConfig,
  type ResInfo,
  type ResError,
  type ResPrompt,
  type ResSession,
  type ResSessionList,
  type ResSessionTree,
  type ServerFrame,
  type SessionFrame,
  type SessionSummary,
  type SessionTreeEntry,
} from "@piswitch/protocol"
import { useEffect, useRef, useState } from "react"
import type { ComposerNotice } from "./ComposerView"
import { InteractionCards } from "./InteractionCard"
import { LifecycleSheet } from "./LifecycleView"
import { ConfigPanel } from "./ConfigPanel"
import { applyConfigResult, applyInfoResult, downloadHtml, type ConfigState, type InfoState } from "./config"
import { abortRequest, commandErrorLabel, dispositionLabel, promptRequest, type ComposerAction } from "./composer"
import {
  applyCompletionList,
  applyCompletionResults,
  completionListRequest,
  completionQueryRequest,
  forgetCompletion,
  type FileCompletion,
  type InstanceCompletion,
} from "./completion"
import {
  cancelledNotice,
  commandSpec,
  endsInstance,
  leftNotice,
  lifecycleCommandFor,
  pickerFailed,
  pickerFilled,
  pickerOptionsFor,
  sessionListRequest,
  sessionTreeRequest,
  sheetOpened,
  type LifecycleAction,
  type LifecycleSheet as LifecycleSheetState,
} from "./lifecycle"
import { TranscriptPane } from "./TranscriptPane"
import {
  answerRequest,
  applyClosed,
  applyPending,
  applyPendingSet,
  applyRelayError,
  applyRequest,
  applyResult,
  cancelRequest,
  emptyInteractions,
  listPendingRequest,
  markAttempt,
  type InteractionCardState,
  type InteractionOutcome,
  type InteractionState,
} from "./interactions"
// Registers the shipped renderers as a side effect of loading the app: after this
// import, a question from a plugin with a renderer draws with it.
import "./renderers"
import { applyFrame, emptyTree, findInstance, instanceCount, type TreeState } from "./tree"
import {
  applyBlob,
  applyBlobError,
  applyHistoryError,
  applyHistoryPage,
  applySessionFrame,
  applySnapshot,
  emptyTranscript,
  markHistoryUnprovable,
  requestBody,
  type TranscriptState,
} from "./transcript"

type ConnectionState = "connecting" | "open" | "closed"

interface PageRequest {
  instanceId: string
  direction: "older" | "newer"
}

interface BodyRequest {
  instanceId: string
  entryId: string
  part: HistoryBlobPart
}

function connectionLabel(state: ConnectionState): string {
  if (state === "open") return "Connected"
  if (state === "connecting") return "Connecting…"
  return "Disconnected"
}

function socketUrl(): string {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:"
  return `${scheme}//${window.location.host}/`
}

function isResponseFrame(type: string): boolean {
  return type.startsWith("res.")
}

export function App() {
  const [tree, setTree] = useState<TreeState>(emptyTree)
  const [transcripts, setTranscripts] = useState<Record<string, TranscriptState>>({})
  const [selected, setSelected] = useState<string | undefined>(undefined)
  const [connection, setConnection] = useState<ConnectionState>("connecting")
  const [connectionEpoch, setConnectionEpoch] = useState(0)
  const [notices, setNotices] = useState<Record<string, ComposerNotice>>({})
  const [sheet, setSheet] = useState<LifecycleSheetState>({ step: "closed" })
  /** What the tree says after an instance-ending command took the reader's instance away. */
  const [treeNotice, setTreeNotice] = useState<string | undefined>(undefined)
  /** The bounded lists each instance pushed, dropped when it leaves. */
  const [completions, setCompletions] = useState<Record<string, InstanceCompletion>>({})
  const [configs, setConfigs] = useState<Record<string, ConfigState>>({})
  const [infos, setInfos] = useState<Record<string, InfoState>>({})
  /** The last `@` walk per instance, with the prefix it answered. */
  const [fileCompletions, setFileCompletions] = useState<Record<string, FileCompletion>>({})
  /** The open plugin interactions per instance, until the plugin closes each one. */
  const [interactions, setInteractions] = useState<Record<string, InteractionState>>({})
  const socketRef = useRef<WebSocket | undefined>(undefined)
  const selectedRef = useRef<string | undefined>(undefined)
  const requestCounter = useRef(0)
  const pageRequests = useRef(new Map<string, PageRequest>())
  const bodyRequests = useRef(new Map<string, BodyRequest>())
  /** Picker requests, so an answer lands in the sheet that asked for it. */
  const pickerRequests = useRef(new Map<string, LifecycleAction>())
  /** The instance-ending command in flight per instance: it explains the leave. */
  const endingActions = useRef(new Map<string, LifecycleAction>())
  /** The instance the open sheet belongs to, so another instance's leave does not close it. */
  const sheetInstance = useRef<string | undefined>(undefined)
  const completionQueries = useRef(new Map<string, { instanceId: string; prefix: string }>())
  /** Pending `listPending` asks, so the cache's answer lands on the right instance. */
  const pendingQueries = useRef(new Map<string, string>())
  /** Answers in flight, so a fast `instance_not_found` reaches the card that asked. */
  const answerAttempts = useRef(new Map<string, string>())

  const send = (frame: ClientFrame) => {
    const socket = socketRef.current
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(encodeFrame(frame))
  }

  const update = (instanceId: string, apply: (state: TranscriptState) => TranscriptState) => {
    setTranscripts((current) => ({
      ...current,
      [instanceId]: apply(current[instanceId] ?? emptyTranscript),
    }))
  }

  const updateInteractions = (instanceId: string, apply: (state: InteractionState) => InteractionState) => {
    setInteractions((current) => {
      const before = current[instanceId] ?? emptyInteractions
      const after = apply(before)
      return after === before ? current : { ...current, [instanceId]: after }
    })
  }

  /** Ask the instance what it still holds: the questions asked before this window connected. */
  const requestPending = (instanceId: string) => {
    const requestId = `pending-${(requestCounter.current += 1)}`
    pendingQueries.current.set(requestId, instanceId)
    send(listPendingRequest(instanceId, requestId))
  }

  /**
   * A history request is answered on the socket that asked, so its request id is
   * all the browser keeps: which instance and which direction it belongs to.
   */
  const requestPage = (instanceId: string, direction: "older" | "newer", cursor?: string) => {
    const requestId = `page-${(requestCounter.current += 1)}`
    pageRequests.current.set(requestId, { instanceId, direction })
    update(instanceId, (state) => ({
      ...state,
      history: state.history ? { ...state.history, loading: true } : state.history,
    }))
    send({
      v: 1,
      type: "history.page",
      requestId,
      instanceId,
      ...(cursor ? (direction === "older" ? { beforeEntryId: cursor } : { afterEntryId: cursor }) : {}),
      limit: HISTORY_PAGE_LIMIT,
      maxBytes: HISTORY_PAGE_MAX_BYTES,
      branch: "active",
    })
  }

  const loadOlder = (instanceId: string) => {
    const history = transcripts[instanceId]?.history
    if (!history || !history.hasOlder || history.loading) return

    if (!history.oldestEntryId) {
      update(instanceId, (state) =>
        markHistoryUnprovable(
          state,
          "Earlier messages cannot be paged from here: the terminal did not name the entry the tail starts at.",
        ),
      )
      return
    }
    requestPage(instanceId, "older", history.oldestEntryId)
  }

  const fetchBody = (instanceId: string, entryId: string, part: HistoryBlobPart) => {
    const requestId = `body-${(requestCounter.current += 1)}`
    bodyRequests.current.set(requestId, { instanceId, entryId, part })
    update(instanceId, (state) => requestBody(state, entryId, part))
    send({ v: 1, type: "history.blob.get", requestId, instanceId, entryId, part })
  }

  /** One `@` query for the selected instance: the machine walks its own cwd. */
  const queryFiles = (instanceId: string, prefix: string) => {
    const requestId = `file-${(requestCounter.current += 1)}`
    completionQueries.current.set(requestId, { instanceId, prefix })
    send(completionQueryRequest(instanceId, requestId, prefix))
  }

  const select = (instanceId: string) => {
    setSelected(instanceId)
    // First paint comes from the server's ring; this never reaches the machine.
    send({ v: 1, type: "history.subscribe", instanceId })
    // The lists are per instance (cwd, project packages, model), so switching
    // asks the machine for the selected one's.
    send(completionListRequest(instanceId))
    // A question asked before this window attached is still open on the machine.
    requestPending(instanceId)
    setTranscripts((current) => ({ ...current, [instanceId]: current[instanceId] ?? emptyTranscript }))
  }

  /**
   * A lifecycle answer. `cancelled` is pi refusing the replacement, so the
   * reader stays where they were; a tree move keeps the instance but changes the
   * branch it draws, so the transcript is asked for again.
   */
  const handleLifecycleOutcome = (response: ResSession) => {
    if (response.cancelled) {
      endingActions.current.delete(response.instanceId)
      setNotices((current) => ({
        ...current,
        [response.instanceId]: { tone: "info", text: cancelledNotice(response.action) },
      }))
      return
    }

    if (response.action === "tree") {
      send({ v: 1, type: "history.subscribe", instanceId: response.instanceId })
    }
  }

  /** The picker that asked gets the answer; a sheet that closed meanwhile stays closed. */
  const fillPicker = (
    requestId: string,
    answer: { sessions?: SessionSummary[]; entries?: SessionTreeEntry[]; leafId?: string | null },
  ) => {
    const action = pickerRequests.current.get(requestId)
    if (!action) return
    pickerRequests.current.delete(requestId)

    const source = commandSpec(action).picker?.source
    if (source) setSheet((current) => pickerFilled(current, pickerOptionsFor(source, answer)))
  }

  useEffect(() => {
    selectedRef.current = selected
  }, [selected])

  useEffect(() => {
    let disposed = false
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    const assembler = new ChunkAssembler()
    const socket = new WebSocket(socketUrl())
    socketRef.current = socket

    socket.onopen = () => {
      setConnection("open")
      assembler.clear()
      socket.send(
        encodeFrame({
          v: 1,
          type: "hello",
          role: "web",
          protocol: { min: 1, max: 1 },
        }),
      )

      // A subscriber the server dropped for being too slow comes back to a
      // fresh snapshot rather than trying to resume mid-stream (#18).
      const instanceId = selectedRef.current
      if (instanceId) {
        socket.send(encodeFrame({ v: 1, type: "history.subscribe", instanceId }))
        socket.send(encodeFrame(completionListRequest(instanceId)))
        requestPending(instanceId)
      }
    }

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return
      const read = readIncoming(event.data, assembler)
      if (read === null || !read.ok) return
      const frame = read.frame

      // A plugin frame the server fanned out is stamped with its instance.
      if (frame.type.startsWith("plugin.interaction.") && typeof frame.instanceId === "string") {
        if (frame.type === "plugin.interaction.request") {
          const request = frame.payload as InteractionRequestRecord
          updateInteractions(frame.instanceId, (state) => applyRequest(state, request))
        } else if (frame.type === "plugin.interaction.result") {
          const result = frame.payload as InteractionResultRecord
          if (typeof result.requestId === "string") answerAttempts.current.delete(result.requestId)
          updateInteractions(frame.instanceId, (state) => applyResult(state, result))
        } else if (frame.type === "plugin.interaction.closed") {
          const closed = frame.payload as InteractionClosedRecord
          updateInteractions(frame.instanceId, (state) => applyClosed(state, closed))
        } else if (frame.type === "plugin.interaction.pending") {
          // The machine reattached and this is the open set it actually holds:
          // anything asked during the gap appears, anything answered elsewhere goes.
          const requests = (frame.payload as { requests?: unknown } | null)?.requests
          if (!Array.isArray(requests)) return
          updateInteractions(frame.instanceId, (state) =>
            applyPendingSet(state, requests as InteractionRequestRecord[]),
          )
        }
        return
      }

      // The extension's answer to a `listPending` ask: it holds the open requests.
      if (frame.type === "plugin.listPending") {
        const instanceId = pendingQueries.current.get(String(frame.requestId))
        if (!instanceId) return
        pendingQueries.current.delete(String(frame.requestId))
        if (frame.ok === false || !Array.isArray(frame.requests)) return
        updateInteractions(instanceId, (state) =>
          applyPending(state, frame.requests as InteractionRequestRecord[]),
        )
        return
      }

      if (isResponseFrame(read.frame.type)) {
        if (read.frame.type === "res.prompt") {
          const response = read.frame as unknown as ResPrompt
          setNotices((current) => ({
            ...current,
            [response.instanceId]: { tone: "info", text: dispositionLabel(response.disposition) },
          }))
        } else if (read.frame.type === "res.abort") {
          const response = read.frame as unknown as ResAbort
          setNotices((current) => ({
            ...current,
            [response.instanceId]: { tone: response.ok ? "info" : "error", text: response.ok ? "Aborted" : "Abort failed" },
          }))
        } else if (read.frame.type === "res.error") {
          const response = read.frame as unknown as ResError
          const attemptInstance = answerAttempts.current.get(response.requestId)
          if (attemptInstance) {
            answerAttempts.current.delete(response.requestId)
            updateInteractions(attemptInstance, (state) =>
              applyRelayError(state, response.requestId, response.code),
            )
            return
          }
          const action = pickerRequests.current.get(response.requestId)
          if (action) {
            pickerRequests.current.delete(response.requestId)
            setSheet((current) => pickerFailed(current, commandErrorLabel(response.code)))
          } else {
            setNotices((current) => ({
              ...current,
              [response.instanceId]: { tone: "error", text: commandErrorLabel(response.code) },
            }))
          }
        }
        return
      }

      if (frame.type === "res.session") {
        handleLifecycleOutcome(frame as unknown as ResSession)
        return
      }

      if (frame.type === "res.info") {
        const result = frame as unknown as ResInfo
        if (result.ok && result.action === "export" && result.html) {
          downloadHtml(result.filename ?? "pi-session.html", result.html)
          return
        }
        setInfos((current) => ({ ...current, [result.instanceId]: applyInfoResult(result) }))
        return
      }

      if (frame.type === "res.config") {
        const result = frame as unknown as ResConfig
        setConfigs((current) => ({
          ...current,
          [result.instanceId]: applyConfigResult(current[result.instanceId] ?? {}, result),
        }))
        return
      }

      if (frame.type === "res.session_list") {
        fillPicker(String(frame.requestId), { sessions: (frame as unknown as ResSessionList).sessions })
        return
      }

      if (frame.type === "res.session_tree") {
        const answer = frame as unknown as ResSessionTree
        fillPicker(String(frame.requestId), { entries: answer.entries, leafId: answer.leafId })
        return
      }

      if (frame.type === "instance.snapshot") {
        const snapshot = frame as unknown as InstanceSnapshot
        update(snapshot.instanceId, (state) => applySnapshot(state, snapshot))
        return
      }

      if (frame.type === "history.page") {
        const pending = pageRequests.current.get(String(frame.requestId))
        if (!pending) return
        pageRequests.current.delete(String(frame.requestId))
        update(pending.instanceId, (state) =>
          frame.ok === false
            ? applyHistoryError(state, frame as unknown as HistoryPageErrorFrame, pending.direction)
            : applyHistoryPage(state, frame as unknown as HistoryPageFrame, pending.direction),
        )
        return
      }

      if (frame.type === "completion.list") {
        const list = frame as unknown as CompletionList
        setCompletions((current) => ({
          ...current,
          [list.instanceId]: applyCompletionList(current[list.instanceId], list),
        }))
        return
      }

      if (frame.type === "completion.results") {
        const results = frame as unknown as CompletionResults
        const pending = completionQueries.current.get(results.requestId)
        if (!pending) return
        completionQueries.current.delete(results.requestId)
        setFileCompletions((current) => ({
          ...current,
          [pending.instanceId]: applyCompletionResults(results, pending.prefix),
        }))
        return
      }

      if (frame.type === "history.blob.get") {
        const pending = bodyRequests.current.get(String(frame.requestId))
        if (!pending) return
        bodyRequests.current.delete(String(frame.requestId))
        update(pending.instanceId, (state) =>
          frame.ok === false
            ? applyBlobError(state, pending.entryId, pending.part)
            : applyBlob(state, frame as unknown as HistoryBlobFrame),
        )
        return
      }

      if (frame.type.startsWith("session.")) {
        const sessionFrame = frame as unknown as SessionFrame
        update(sessionFrame.instanceId, (state) => applySessionFrame(state, sessionFrame))
        return
      }

      const serverFrame = frame as unknown as ServerFrame
      setTree((current) => applyFrame(current, serverFrame))

      if (serverFrame.type === "instance.left") {
        setTranscripts((current) => {
          const { [serverFrame.instanceId]: _gone, ...rest } = current
          return rest
        })
        const ended = endingActions.current.get(serverFrame.instanceId)
        endingActions.current.delete(serverFrame.instanceId)
        if (ended) setTreeNotice(leftNotice(ended))
        if (sheetInstance.current === serverFrame.instanceId) {
          sheetInstance.current = undefined
          setSheet({ step: "closed" })
        }
        setSelected((current) => (current === serverFrame.instanceId ? undefined : current))
        setCompletions((current) => forgetCompletion(current, serverFrame.instanceId))
        setFileCompletions((current) => forgetCompletion(current, serverFrame.instanceId))
        setInteractions((current) => {
          const { [serverFrame.instanceId]: _closed, ...rest } = current
          return rest
        })
        for (const [requestId, instanceId] of pendingQueries.current) {
          if (instanceId === serverFrame.instanceId) pendingQueries.current.delete(requestId)
        }
        for (const [requestId, instanceId] of answerAttempts.current) {
          if (instanceId === serverFrame.instanceId) answerAttempts.current.delete(requestId)
        }
        for (const [requestId, pending] of completionQueries.current) {
          if (pending.instanceId === serverFrame.instanceId) completionQueries.current.delete(requestId)
        }
      }
    }

    socket.onclose = () => {
      setConnection("closed")
      if (!disposed) {
        reconnectTimer = setTimeout(() => {
          if (!disposed) setConnectionEpoch((epoch) => epoch + 1)
        }, 500)
      }
    }

    return () => {
      disposed = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      socketRef.current = undefined
      socket.close()
    }
  }, [connectionEpoch])

  const count = instanceCount(tree)
  const instance: InstanceView | undefined = selected ? findInstance(tree, selected) : undefined

  /** Opening a command: confirm where it has a consequence, ask the machine where it needs choices. */
  const openLifecycle = (instanceId: string, action: LifecycleAction) => {
    sheetInstance.current = instanceId
    setSheet(sheetOpened(action))

    const picker = commandSpec(action).picker
    if (!picker) return

    const requestId = `pick-${(requestCounter.current += 1)}`
    pickerRequests.current.set(requestId, action)
    if (picker.source === "sessions") send(sessionListRequest(instanceId, requestId))
    else send(sessionTreeRequest(instanceId, requestId))
  }

  const runLifecycle = (instanceId: string, action: LifecycleAction, pickedId?: string) => {
    // Remembered per instance: the leave it causes is what the tree has to explain.
    if (endsInstance(action)) endingActions.current.set(instanceId, action)
    send(lifecycleCommandFor(instanceId, crypto.randomUUID(), action, pickedId))
    sheetInstance.current = undefined
    setSheet({ step: "closed" })
  }

  const sendPrompt = (action: ComposerAction, text: string) => {
    const socket = socketRef.current
    if (!socket || !instance) return
    const requestId = crypto.randomUUID()
    socket.send(encodeFrame(promptRequest(instance.instanceId, requestId, text, action)))
    setNotices((current) => ({
      ...current,
      [instance.instanceId]: { tone: "info", text: "Sending…" },
    }))
  }

  const abortRun = () => {
    const socket = socketRef.current
    if (!socket || !instance) return
    socket.send(encodeFrame(abortRequest(instance.instanceId, crypto.randomUUID())))
  }

  /**
   * One attempt from this window. The plugin owns first-answer-wins, but the
   * card refuses a second submit while it waits, and the attempt id is kept so
   * a fast `instance_not_found` can be shown on the card rather than nowhere.
   */
  const answerInteraction = (card: InteractionCardState, outcome: InteractionOutcome) => {
    if (!instance) return
    const instanceId = instance.instanceId
    const requestId = crypto.randomUUID()
    const before = interactions[instanceId] ?? emptyInteractions
    const marked = markAttempt(before, card.request.interactionId, requestId)
    if (marked === before) return

    answerAttempts.current.set(requestId, instanceId)
    setInteractions((current) => ({ ...current, [instanceId]: marked }))
    send(
      "cancel" in outcome
        ? cancelRequest(instanceId, card.request.interactionId, requestId)
        : answerRequest(instanceId, card.request.interactionId, requestId, outcome.answer),
    )
  }

  return (
    <div className="app">
      <header className="app-header">
        <div>
          <h1 className="app-title">PiSwitch</h1>
          <p className="app-subtitle">
            {instance
              ? "The terminal's transcript, streamed live."
              : "Live instances, grouped by machine and working directory."}
          </p>
        </div>
        <p className="connection" data-state={connection} role="status">
          <span className="connection-mark" aria-hidden="true" />
          {connectionLabel(connection)}
        </p>
      </header>

      <main className="app-main">
        {instance ? (
          <>
            <TranscriptPane
              instance={instance}
              transcript={transcripts[instance.instanceId] ?? emptyTranscript}
              onClose={() => setSelected(undefined)}
              onPrompt={sendPrompt}
              onAbort={abortRun}
              {...(notices[instance.instanceId] ? { composerNotice: notices[instance.instanceId] } : {})}
              {...(completions[instance.instanceId] ? { completion: completions[instance.instanceId] } : {})}
              {...(fileCompletions[instance.instanceId]
                ? { fileCompletion: fileCompletions[instance.instanceId] }
                : {})}
              onQueryFiles={(prefix) => queryFiles(instance.instanceId, prefix)}
              onLoadOlder={() => loadOlder(instance.instanceId)}
              onFetchBody={(entryId, part) => fetchBody(instance.instanceId, entryId, part)}
              onCommand={(action) => openLifecycle(instance.instanceId, action)}
            />
            <ConfigPanel
              instance={instance}
              completion={completions[instance.instanceId]}
              state={configs[instance.instanceId]}
              info={infos[instance.instanceId]}
              onInfo={(action) => {
                send({ v: 1, type: "cmd.info", instanceId: instance.instanceId, requestId: crypto.randomUUID(), action })
              }}
              onRun={(action, extra) => {
                const requestId = crypto.randomUUID()
                send({
                  v: 1,
                  type: "cmd.config",
                  instanceId: instance.instanceId,
                  requestId,
                  action,
                  ...(extra.value !== undefined ? { value: extra.value } : {}),
                  ...(extra.instructions !== undefined ? { instructions: extra.instructions } : {}),
                })
              }}
            />
            <InteractionCards
              cards={interactions[instance.instanceId] ?? emptyInteractions}
              onSubmit={answerInteraction}
            />
            <LifecycleSheet
              sheet={sheet}
              instance={instance}
              onConfirm={() => {
                if (sheet.step === "confirm") runLifecycle(instance.instanceId, sheet.action)
              }}
              onPick={(option) => {
                if (sheet.step === "pick") runLifecycle(instance.instanceId, sheet.action, option.id)
              }}
              onCancel={() => {
                sheetInstance.current = undefined
                setSheet({ step: "closed" })
              }}
            />
          </>
        ) : count === 0 ? (
          <section className="empty" aria-live="polite">
            <h2>No live instances</h2>
            <p>
              Start pi with the PiSwitch extension attached. It appears here under its machine and
              working directory.
            </p>
          </section>
        ) : (
          <div className="tree-scroll">
            {treeNotice ? (
              <p className="tree-notice" role="status">
                {treeNotice}
              </p>
            ) : null}

            <nav className="tree" aria-label="Instance tree">
              {tree.machines.map((machineEntry) => (
                <section
                  className="machine"
                  key={machineEntry.machine.id}
                  aria-labelledby={`machine-${machineEntry.machine.id}`}
                >
                  <h2 className="machine-name" id={`machine-${machineEntry.machine.id}`}>
                    {machineEntry.machine.name}
                  </h2>

                  {machineEntry.cwds.map((group) => (
                    <div className="cwd" key={group.cwd.path}>
                      <h3 className="cwd-heading">
                        <span className="cwd-label">{group.cwd.label}</span>
                        {group.cwd.label !== group.cwd.path ? (
                          <span className="cwd-path">{group.cwd.path}</span>
                        ) : null}
                      </h3>

                      <ul className="instances">
                        {group.instances.map((entry) => (
                          <li key={entry.instanceId}>
                            <button
                              type="button"
                              className="instance"
                              data-state={entry.state}
                              onClick={() => select(entry.instanceId)}
                            >
                              <span className="instance-name">{entry.name}</span>
                              <span className="state-badge" data-state={entry.state}>
                                <span className="state-mark" aria-hidden="true" />
                                {entry.state === "live" ? "Live" : "Stale · read-only"}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </section>
              ))}
            </nav>
          </div>
        )}
      </main>
    </div>
  )
}
