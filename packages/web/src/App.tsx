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
  type InstanceView,
  type ResAbort,
  type ResError,
  type ResPrompt,
  type ServerFrame,
  type SessionFrame,
} from "@piswitch/protocol"
import { useEffect, useRef, useState } from "react"
import type { ComposerNotice } from "./ComposerView"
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
import { TranscriptPane } from "./TranscriptPane"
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
  /** The bounded lists each instance pushed, dropped when it leaves. */
  const [completions, setCompletions] = useState<Record<string, InstanceCompletion>>({})
  /** The last `@` walk per instance, with the prefix it answered. */
  const [fileCompletions, setFileCompletions] = useState<Record<string, FileCompletion>>({})
  const socketRef = useRef<WebSocket | undefined>(undefined)
  const selectedRef = useRef<string | undefined>(undefined)
  const requestCounter = useRef(0)
  const pageRequests = useRef(new Map<string, PageRequest>())
  const bodyRequests = useRef(new Map<string, BodyRequest>())
  const completionQueries = useRef(new Map<string, { instanceId: string; prefix: string }>())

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
    setTranscripts((current) => ({ ...current, [instanceId]: current[instanceId] ?? emptyTranscript }))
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
      }
    }

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return
      const read = readIncoming(event.data, assembler)
      if (read === null || !read.ok) return
      const frame = read.frame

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
          setNotices((current) => ({
            ...current,
            [response.instanceId]: { tone: "error", text: commandErrorLabel(response.code) },
          }))
        }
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
        setSelected((current) => (current === serverFrame.instanceId ? undefined : current))
        setCompletions((current) => forgetCompletion(current, serverFrame.instanceId))
        setFileCompletions((current) => forgetCompletion(current, serverFrame.instanceId))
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
          />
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
