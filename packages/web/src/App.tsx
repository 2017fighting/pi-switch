import { encodeFrame, readFrame, type InstanceView, type ServerFrame, type SessionFrame } from "@piswitch/protocol"
import { useEffect, useState } from "react"
import { TranscriptPane } from "./TranscriptPane"
import { applyFrame, emptyTree, findInstance, instanceCount, type TreeState } from "./tree"
import { applySessionFrame, emptyTranscript, type TranscriptState } from "./transcript"

type ConnectionState = "connecting" | "open" | "closed"

function connectionLabel(state: ConnectionState): string {
  if (state === "open") return "Connected"
  if (state === "connecting") return "Connecting…"
  return "Disconnected"
}

function socketUrl(): string {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:"
  return `${scheme}//${window.location.host}/`
}

function isSessionFrame(type: string): boolean {
  return type.startsWith("session.")
}

export function App() {
  const [tree, setTree] = useState<TreeState>(emptyTree)
  const [transcripts, setTranscripts] = useState<Record<string, TranscriptState>>({})
  const [selected, setSelected] = useState<string | undefined>(undefined)
  const [connection, setConnection] = useState<ConnectionState>("connecting")

  useEffect(() => {
    const socket = new WebSocket(socketUrl())

    socket.onopen = () => {
      setConnection("open")
      socket.send(
        encodeFrame({
          v: 1,
          type: "hello",
          role: "web",
          protocol: { min: 1, max: 1 },
        }),
      )
    }

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return
      const read = readFrame(event.data)
      if (!read.ok) return

      if (isSessionFrame(read.frame.type)) {
        const frame = read.frame as unknown as SessionFrame
        setTranscripts((current) => ({
          ...current,
          [frame.instanceId]: applySessionFrame(current[frame.instanceId] ?? emptyTranscript, frame),
        }))
        return
      }

      const frame = read.frame as unknown as ServerFrame
      setTree((current) => applyFrame(current, frame))

      if (frame.type === "instance.left") {
        setTranscripts((current) => {
          const { [frame.instanceId]: _gone, ...rest } = current
          return rest
        })
        setSelected((current) => (current === frame.instanceId ? undefined : current))
      }
    }

    socket.onclose = () => {
      setConnection("closed")
    }

    return () => {
      socket.close()
    }
  }, [])

  const count = instanceCount(tree)
  const instance: InstanceView | undefined = selected ? findInstance(tree, selected) : undefined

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
                              onClick={() => setSelected(entry.instanceId)}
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
