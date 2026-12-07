import { encodeFrame, readFrame, type ServerFrame } from "@piswitch/protocol"
import { useEffect, useState } from "react"
import { applyFrame, emptyTree, instanceCount, type TreeState } from "./tree"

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

export function App() {
  const [tree, setTree] = useState<TreeState>(emptyTree)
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
      setTree((current) => applyFrame(current, read.frame as unknown as ServerFrame))
    }

    socket.onclose = () => {
      setConnection("closed")
    }

    return () => {
      socket.close()
    }
  }, [])

  const count = instanceCount(tree)

  return (
    <div className="app">
      <header className="app-header">
        <div>
          <h1 className="app-title">PiSwitch</h1>
          <p className="app-subtitle">Live instances, grouped by machine and working directory.</p>
        </div>
        <p className="connection" data-state={connection} role="status">
          <span className="connection-mark" aria-hidden="true" />
          {connectionLabel(connection)}
        </p>
      </header>

      <main className="app-main">
        {count === 0 ? (
          <section className="empty" aria-live="polite">
            <h2>No live instances</h2>
            <p>
              Start pi with the PiSwitch extension attached. It appears here under its machine and
              working directory.
            </p>
          </section>
        ) : (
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
                      {group.instances.map((instance) => (
                        <li
                          className="instance"
                          key={instance.instanceId}
                          data-state={instance.state}
                        >
                          <span className="instance-name">{instance.name}</span>
                          <span className="state-badge" data-state={instance.state}>
                            <span className="state-mark" aria-hidden="true" />
                            {instance.state === "live" ? "Live" : "Stale · read-only"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </section>
            ))}
          </nav>
        )}
      </main>
    </div>
  )
}
