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
  type RecordBlock,
  type ResAbort,
  type ResConfig,
  type ResError,
  type ResInfo,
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
import { ConfigPanel, type ThemePreference } from "./ConfigPanel"
import { InteractionCards } from "./InteractionCard"
import { LifecycleSheet } from "./LifecycleView"
import { TranscriptPane } from "./TranscriptPane"
import { TreeRail, type ConnectionState } from "./TreeRail"
import {
  applyCompletionList,
  applyCompletionResults,
  completionListRequest,
  completionQueryRequest,
  forgetCompletion,
  type FileCompletion,
  type InstanceCompletion,
} from "./completion"
import { abortRequest, commandErrorLabel, dispositionLabel, promptRequest, type ComposerAction } from "./composer"
import { applyConfigResult, applyInfoResult, downloadHtml, type ConfigState, type InfoState } from "./config"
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
  treeDisplayOptions,
  type LifecycleAction,
  type LifecycleSheet as LifecycleSheetState,
} from "./lifecycle"
// Registers the shipped renderers as a side effect of loading the app: after this
// import, a question from a plugin with a renderer draws with it.
import "./renderers"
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
import { applyFrame, emptyTree, findInstance, instanceCount, type TreeState } from "./tree"

interface PageRequest {
  instanceId: string
  direction: "older" | "newer"
}

interface BodyRequest {
  instanceId: string
  entryId: string
  part: HistoryBlobPart
}

interface PendingReplacement {
  machineId: string
  cwdPath: string
  action: LifecycleAction
  forkPrefillText?: string
  expiresAt: number
}

function findInstanceLocation(
  tree: TreeState,
  instanceId: string,
): { machineId: string; cwdPath: string } | undefined {
  for (const machineEntry of tree.machines) {
    for (const group of machineEntry.cwds) {
      if (group.instances.some((entry) => entry.instanceId === instanceId)) {
        return { machineId: machineEntry.machine.id, cwdPath: group.cwd.path }
      }
    }
  }
  return undefined
}

function extractUserText(
  transcript: TranscriptState | undefined,
  entryId: string | undefined,
  fallback?: string,
): string | undefined {
  if (entryId && transcript) {
    for (const item of transcript.items) {
      if (item.kind !== "message" || item.record.entryId !== entryId) continue
      const texts = item.record.blocks
        .filter((block): block is Extract<RecordBlock, { type: "text" }> => block.type === "text")
        .map((block) => block.text)
      if (texts.length > 0) return texts.join("\n")
    }
  }
  return fallback
}

const THEME_STORAGE_KEY = "piswitch-theme"

function readInitialTheme(): ThemePreference {
  if (typeof document === "undefined") return "light dark"
  const meta = document.querySelector('meta[name="color-scheme"]')?.getAttribute("content")
  return meta === "light" || meta === "dark" ? meta : "light dark"
}

function applyThemePreference(next: ThemePreference): void {
  if (typeof document === "undefined") return
  const meta = document.querySelector('meta[name="color-scheme"]')
  if (meta) meta.setAttribute("content", next)
  try {
    if (next === "light dark") localStorage.removeItem(THEME_STORAGE_KEY)
    else localStorage.setItem(THEME_STORAGE_KEY, next)
  } catch {}
}

function socketUrl(): string {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:"
  return `${scheme}//${window.location.host}/`
}

function findMachineName(tree: TreeState, instanceId: string): string | undefined {
  for (const machineEntry of tree.machines) {
    for (const group of machineEntry.cwds) {
      if (group.instances.some((entry) => entry.instanceId === instanceId)) {
        return machineEntry.machine.name
      }
    }
  }
  return undefined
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
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false)
  const [theme, setTheme] = useState<ThemePreference>(readInitialTheme)
  const [composerPrefill, setComposerPrefill] = useState<
    { instanceId: string; id: number; text: string } | undefined
  >(undefined)

  const socketRef = useRef<WebSocket | undefined>(undefined)
  const selectedRef = useRef<string | undefined>(undefined)
  const treeRef = useRef<TreeState>(emptyTree)
  const transcriptsRef = useRef<Record<string, TranscriptState>>({})
  const autoSelectedOnce = useRef(false)
  const prefillCounter = useRef(0)
  const pendingReplacement = useRef<PendingReplacement | undefined>(undefined)
  const initialPageFetched = useRef(new Set<string>())
  const mainPaneRef = useRef<HTMLElement>(null)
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
  /** Pending `cmd.config` values so older extensions without `res.config.value` still update UI. */
  const configRequests = useRef(new Map<string, string>())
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

  const hasPageRequestInFlight = (instanceId: string): boolean => {
    for (const pending of pageRequests.current.values()) {
      if (pending.instanceId === instanceId) return true
    }
    return false
  }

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
      if (transcripts[instanceId]?.items.length === 0) {
        requestPage(instanceId, "older")
        return
      }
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

  const select = (instanceId: string, keepPendingReplacement = false) => {
    if (!keepPendingReplacement) pendingReplacement.current = undefined
    initialPageFetched.current.delete(instanceId)
    setSelected(instanceId)
    setTreeNotice(undefined)
    setMobileTreeOpen(false)
    // First paint comes from the server's ring; this never reaches the machine.
    send({ v: 1, type: "history.subscribe", instanceId })
    // The lists are per instance (cwd, project packages, model), so switching
    // asks the machine for the selected one's.
    send(completionListRequest(instanceId))
    // A question asked before this window attached is still open on the machine.
    requestPending(instanceId)
    setTranscripts((current) => ({ ...current, [instanceId]: current[instanceId] ?? emptyTranscript }))
  }

  const handleLifecycleOutcome = (response: ResSession) => {
    if (response.cancelled) {
      endingActions.current.delete(response.instanceId)
      if (pendingReplacement.current?.action === response.action) {
        pendingReplacement.current = undefined
      }
      setNotices((current) => ({
        ...current,
        [response.instanceId]: { tone: "info", text: cancelledNotice(response.action) },
      }))
      return
    }

    if (response.action === "tree") {
      initialPageFetched.current.add(response.instanceId)
      update(response.instanceId, (state) => ({
        ...state,
        items: [],
        streaming: undefined,
        history: state.history
          ? { ...state.history, oldestEntryId: undefined, complete: false, hasOlder: false, loading: false }
          : undefined,
      }))
      requestPage(response.instanceId, "older")
    }
  }

  const fillPicker = (
    requestId: string,
    answer: { sessions?: SessionSummary[]; entries?: SessionTreeEntry[]; leafId?: string | null },
  ) => {
    const action = pickerRequests.current.get(requestId)
    if (!action) return
    pickerRequests.current.delete(requestId)

    const source = commandSpec(action).picker?.source
    if (source === "tree") {
      setSheet((current) =>
        pickerFilled(current, treeDisplayOptions(answer.entries ?? [], answer.leafId ?? null)),
      )
    } else if (source) {
      setSheet((current) => pickerFilled(current, pickerOptionsFor(source, answer)))
    }
  }

  useEffect(() => {
    selectedRef.current = selected
  }, [selected])

  useEffect(() => {
    treeRef.current = tree
  }, [tree])

  useEffect(() => {
    transcriptsRef.current = transcripts
  }, [transcripts])

  useEffect(() => {
    if (mainPaneRef.current) {
      mainPaneRef.current.inert = mobileTreeOpen
    }
  }, [mobileTreeOpen])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && mobileTreeOpen) {
        setMobileTreeOpen(false)
      }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return
      const next: ThemePreference =
        event.newValue === "light" || event.newValue === "dark" ? event.newValue : "light dark"
      setTheme(next)
      applyThemePreference(next)
    }
    document.addEventListener("keydown", onKeyDown)
    window.addEventListener("storage", onStorage)
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("storage", onStorage)
    }
  }, [mobileTreeOpen])

  // Auto-select the first live instance on initial load so desktop opens directly into the workspace.
  useEffect(() => {
    if (autoSelectedOnce.current || selected !== undefined || treeNotice !== undefined) return
    const all = tree.machines.flatMap((m) => m.cwds.flatMap((c) => c.instances))
    if (all.length === 0) return
    const first = all.find((entry) => entry.state === "live") ?? all[0]
    if (first) {
      autoSelectedOnce.current = true
      select(first.instanceId)
    }
  }, [tree, selected, treeNotice])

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
          const requests = (frame.payload as { requests?: unknown } | null)?.requests
          if (!Array.isArray(requests)) return
          updateInteractions(frame.instanceId, (state) =>
            applyPendingSet(state, requests as InteractionRequestRecord[]),
          )
        }
        return
      }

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

      if (frame.type === "res.prompt") {
        const response = frame as unknown as ResPrompt
        setNotices((current) => ({
          ...current,
          [response.instanceId]: { tone: "info", text: dispositionLabel(response.disposition) },
        }))
        return
      }

      if (frame.type === "res.abort") {
        const response = frame as unknown as ResAbort
        setNotices((current) => ({
          ...current,
          [response.instanceId]: { tone: response.ok ? "info" : "error", text: response.ok ? "Aborted" : "Abort failed" },
        }))
        return
      }

      if (frame.type === "res.error") {
        const response = frame as unknown as ResError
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
        const requestedValue = configRequests.current.get(result.requestId)
        configRequests.current.delete(result.requestId)
        const enriched: ResConfig =
          result.ok && result.value === undefined && requestedValue !== undefined
            ? { ...result, value: requestedValue }
            : result
        setConfigs((current) => ({
          ...current,
          [enriched.instanceId]: applyConfigResult(current[enriched.instanceId] ?? {}, enriched),
        }))
        if (enriched.ok && enriched.action === "thinking" && enriched.value) {
          const level = enriched.value
          update(enriched.instanceId, (state) => ({ ...state, thinkingLevel: level }))
        }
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
        if (
          snapshot.instanceId === selectedRef.current &&
          snapshot.records.length === 0 &&
          (snapshot.entryCount > 0 || snapshot.leafId !== null) &&
          !hasPageRequestInFlight(snapshot.instanceId) &&
          !initialPageFetched.current.has(snapshot.instanceId)
        ) {
          initialPageFetched.current.add(snapshot.instanceId)
          requestPage(snapshot.instanceId, "older")
        }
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
        if (
          sessionFrame.type === "session.head" &&
          sessionFrame.instanceId === selectedRef.current &&
          (sessionFrame.entryCount > 0 || sessionFrame.leafId !== null) &&
          !hasPageRequestInFlight(sessionFrame.instanceId) &&
          !initialPageFetched.current.has(sessionFrame.instanceId)
        ) {
          const cur = transcriptsRef.current[sessionFrame.instanceId]
          if (!cur || cur.items.length === 0) {
            initialPageFetched.current.add(sessionFrame.instanceId)
            requestPage(sessionFrame.instanceId, "older")
          }
        }
        return
      }

      const serverFrame = frame as unknown as ServerFrame
      setTree((current) => applyFrame(current, serverFrame))

      if (serverFrame.type === "instance.joined") {
        const pending = pendingReplacement.current
        if (
          pending &&
          pending.machineId === serverFrame.machine.id &&
          pending.cwdPath === serverFrame.instance.cwd.path &&
          Date.now() < pending.expiresAt
        ) {
          pendingReplacement.current = undefined
          autoSelectedOnce.current = true
          if (pending.forkPrefillText !== undefined) {
            setComposerPrefill({
              instanceId: serverFrame.instance.instanceId,
              id: (prefillCounter.current += 1),
              text: pending.forkPrefillText,
            })
          }
          select(serverFrame.instance.instanceId, true)
        }
      }

      if (serverFrame.type === "instance.left") {
        initialPageFetched.current.delete(serverFrame.instanceId)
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
  const rawInstance: InstanceView | undefined = selected ? findInstance(tree, selected) : undefined
  const activeCompletion = rawInstance ? completions[rawInstance.instanceId] : undefined
  const activeConfig = rawInstance ? configs[rawInstance.instanceId] : undefined
  const resolvedModel =
    (activeConfig?.model?.ok ? activeConfig.model.value : undefined) ??
    rawInstance?.model ??
    activeCompletion?.currentModel ??
    null
  const instance: InstanceView | undefined = rawInstance
    ? { ...rawInstance, model: resolvedModel }
    : undefined
  const activeTranscript = instance ? (transcripts[instance.instanceId] ?? emptyTranscript) : emptyTranscript
  const resolvedThinking =
    activeTranscript.thinkingLevel ??
    (activeConfig?.thinking?.ok ? activeConfig.thinking.value : undefined) ??
    activeCompletion?.currentThinkingLevel
  const effectiveTranscript: TranscriptState =
    resolvedThinking !== undefined && activeTranscript.thinkingLevel !== resolvedThinking
      ? { ...activeTranscript, thinkingLevel: resolvedThinking }
      : activeTranscript
  const machineName = instance ? findMachineName(tree, instance.instanceId) : undefined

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

  const runLifecycle = (
    instanceId: string,
    action: LifecycleAction,
    pickedId?: string,
    pickedLabel?: string,
  ) => {
    if (endsInstance(action)) {
      endingActions.current.set(instanceId, action)
      if (action !== "quit" && selectedRef.current === instanceId) {
        const location = findInstanceLocation(treeRef.current, instanceId)
        if (location) {
          const forkPrefillText =
            action === "fork"
              ? extractUserText(transcriptsRef.current[instanceId], pickedId, pickedLabel)
              : undefined
          pendingReplacement.current = {
            machineId: location.machineId,
            cwdPath: location.cwdPath,
            action,
            ...(forkPrefillText !== undefined ? { forkPrefillText } : {}),
            expiresAt: Date.now() + 15_000,
          }
        }
      }
    }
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

  const changeTheme = (next: ThemePreference) => {
    setTheme(next)
    applyThemePreference(next)
  }

  return (
    <div className="app-frame">
      <div className="app-shell">
        <TreeRail
          tree={tree}
          selectedId={selected}
          connection={connection}
          mobileOpen={mobileTreeOpen}
          onSelect={select}
          onCloseMobile={() => setMobileTreeOpen(false)}
        />

        <main className="main-pane" ref={mainPaneRef}>
          {instance ? (
            <>
              <TranscriptPane
                instance={instance}
                {...(machineName ? { machineName } : {})}
                transcript={effectiveTranscript}
                onClose={() => setSelected(undefined)}
                mobileTreeOpen={mobileTreeOpen}
                onOpenMobileTree={() => setMobileTreeOpen(true)}
                onPrompt={sendPrompt}
                onAbort={abortRun}
                {...(notices[instance.instanceId] ? { composerNotice: notices[instance.instanceId] } : {})}
                {...(composerPrefill && composerPrefill.instanceId === instance.instanceId
                  ? { composerPrefill }
                  : {})}
                {...(completions[instance.instanceId] ? { completion: completions[instance.instanceId] } : {})}
                {...(fileCompletions[instance.instanceId]
                  ? { fileCompletion: fileCompletions[instance.instanceId] }
                  : {})}
                onQueryFiles={(prefix) => queryFiles(instance.instanceId, prefix)}
                onLoadOlder={() => loadOlder(instance.instanceId)}
                onFetchBody={(entryId, part) => fetchBody(instance.instanceId, entryId, part)}
                onCommand={(action) => openLifecycle(instance.instanceId, action)}
                headerControls={
                  <ConfigPanel
                    instance={instance}
                    completion={completions[instance.instanceId]}
                    state={configs[instance.instanceId]}
                    info={infos[instance.instanceId]}
                    thinkingLevel={effectiveTranscript.thinkingLevel}
                    theme={theme}
                    onThemeChange={changeTheme}
                    onInfo={(action) => {
                      send({ v: 1, type: "cmd.info", instanceId: instance.instanceId, requestId: crypto.randomUUID(), action })
                    }}
                    onRun={(action, extra) => {
                      const requestId = crypto.randomUUID()
                      if (extra.value !== undefined) configRequests.current.set(requestId, extra.value)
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
                }
                interactionDock={
                  <InteractionCards
                    cards={interactions[instance.instanceId] ?? emptyInteractions}
                    onSubmit={answerInteraction}
                  />
                }
              />
              <LifecycleSheet
                sheet={sheet}
                instance={instance}
                onConfirm={() => {
                  if (sheet.step === "confirm") runLifecycle(instance.instanceId, sheet.action)
                }}
                onPick={(option) => {
                  if (sheet.step === "pick") runLifecycle(instance.instanceId, sheet.action, option.id, option.label)
                }}
                onCancel={() => {
                  sheetInstance.current = undefined
                  setSheet({ step: "closed" })
                }}
              />
            </>
          ) : (
            <>
              <header className="ws-header">
                <div className="ws-header-left">
                  <button
                    type="button"
                    className="mobile-tree-btn"
                    aria-label="Open instance tree"
                    aria-expanded={mobileTreeOpen}
                    onClick={() => setMobileTreeOpen(true)}
                  >
                    ☰
                  </button>
                  <div className="ws-breadcrumb">
                    <div className="ws-title-row">
                      <h1 className="ws-instance-title">PiSwitch</h1>
                    </div>
                    <div className="ws-path-sub">
                      {count === 0 ? "Waiting for terminal instances" : "Select an instance from the tree"}
                    </div>
                  </div>
                </div>
                <div className="ws-header-right">
                  <div className="segmented" role="group" aria-label="Color scheme">
                    {(["light dark", "light", "dark"] as const).map((option) => (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={theme === option}
                        onClick={() => changeTheme(option)}
                      >
                        {option === "light dark" ? "System" : option === "light" ? "Light" : "Dark"}
                      </button>
                    ))}
                  </div>
                </div>
              </header>

              {treeNotice ? (
                <div className="state-banner info" role="status">
                  <span>{treeNotice}</span>
                  <button type="button" className="btn" onClick={() => setTreeNotice(undefined)}>
                    Dismiss
                  </button>
                </div>
              ) : null}

              <div className="empty-stage">
                <section className="empty" aria-live="polite">
                  <h2>{count === 0 ? "No live instances" : "No instance selected"}</h2>
                  <p>
                    {count === 0
                      ? "Start pi with the PiSwitch extension attached. It appears in the tree under its machine and working directory."
                      : "Pick a live or stale instance from the tree to view its transcript and send prompts."}
                  </p>
                  {count > 0 ? (
                    <button type="button" className="btn primary mobile-tree-btn" onClick={() => setMobileTreeOpen(true)}>
                      Browse instances
                    </button>
                  ) : null}
                </section>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  )
}
