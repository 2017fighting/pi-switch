import type { InstanceView } from "@piswitch/protocol"
import { useEffect, useRef } from "react"
import { instanceCount, type TreeState } from "./tree"

export type ConnectionState = "connecting" | "open" | "closed"

export interface TreeRailProps {
  tree: TreeState
  selectedId: string | undefined
  connection: ConnectionState
  mobileOpen: boolean
  onSelect(instanceId: string): void
  onCloseMobile(): void
}

function connectionLabel(state: ConnectionState): string {
  if (state === "open") return "Connected"
  if (state === "connecting") return "Connecting…"
  return "Disconnected"
}

function machineMeta(instances: InstanceView[]): string {
  const live = instances.filter((entry) => entry.state === "live").length
  const stale = instances.length - live
  if (live > 0 && stale > 0) return `${live} live · ${stale} stale`
  if (live > 0) return `${live} live`
  return `${stale} stale`
}

export function TreeRail({
  tree,
  selectedId,
  connection,
  mobileOpen,
  onSelect,
  onCloseMobile,
}: TreeRailProps) {
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (mobileOpen && !wasOpenRef.current) {
      closeBtnRef.current?.focus()
    }
    wasOpenRef.current = mobileOpen
  }, [mobileOpen])

  const allInstances = tree.machines.flatMap((m) => m.cwds.flatMap((c) => c.instances))
  const totalCount = instanceCount(tree)
  const liveCount = allInstances.filter((entry) => entry.state === "live").length
  const host = typeof window !== "undefined" ? window.location.host : "localhost"

  return (
    <aside
      className={mobileOpen ? "tree-rail is-mobile-open" : "tree-rail"}
      aria-label="Instance tree"
      role={mobileOpen ? "dialog" : undefined}
      aria-modal={mobileOpen ? true : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget && mobileOpen) onCloseMobile()
      }}
    >
      <div className="tree-rail-inner">
        <div className="tree-header">
          <div className="tree-title">
            <span aria-hidden="true">⌘</span>
            <span>Instances</span>
            <span className={liveCount > 0 ? "pill live" : "pill neutral"}>
              {liveCount > 0 ? `${liveCount} live` : `${totalCount} total`}
            </span>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="tree-close-mobile"
            aria-label="Close tree"
            onClick={onCloseMobile}
          >
            ✕
          </button>
        </div>

        <div className="tree-scroll">
          {totalCount === 0 ? (
            <p className="tree-empty-rail">
              No live instances. Start <code>pi</code> with the PiSwitch extension attached to appear under its machine
              and working directory.
            </p>
          ) : (
            <nav aria-label="Machines and instances">
              {tree.machines.map((machineEntry) => {
                const machineInstances = machineEntry.cwds.flatMap((group) => group.instances)
                return (
                  <div
                    className="machine-group"
                    key={machineEntry.machine.id}
                    role="group"
                    aria-label={`Machine ${machineEntry.machine.name}`}
                  >
                    <div className="machine-row">
                      <span className="machine-name">
                        <span aria-hidden="true">▣</span>
                        <span>{machineEntry.machine.name}</span>
                      </span>
                      <span className="muted">{machineMeta(machineInstances)}</span>
                    </div>

                    {machineEntry.cwds.map((group) => (
                      <div className="cwd-group" key={group.cwd.path}>
                        <div className="cwd-label" title={group.cwd.path}>
                          <span aria-hidden="true">↳</span>
                          <span>{group.cwd.label}</span>
                        </div>

                        {group.instances.map((entry) => {
                          const isCurrent = entry.instanceId === selectedId
                          const stateCls = entry.state === "stale" ? "is-stale" : ""
                          const badge =
                            entry.state === "live" ? (
                              entry.hasPendingInteraction ? (
                                <span className="pill accent">Question</span>
                              ) : (
                                <span className="pill live">Live</span>
                              )
                            ) : (
                              <span className="pill stale">Stale</span>
                            )

                          return (
                            <button
                              key={entry.instanceId}
                              type="button"
                              className={`instance-btn ${stateCls}`.trim()}
                              data-state={entry.state}
                              aria-current={isCurrent ? "true" : undefined}
                              onClick={() => onSelect(entry.instanceId)}
                            >
                              <div className="instance-top">
                                <span className="instance-name">
                                  <span className={`status-dot ${entry.state}`} aria-hidden="true" />
                                  <span className="instance-name-text">{entry.name}</span>
                                </span>
                                {badge}
                              </div>
                              <div className="instance-meta">
                                <span>
                                  {entry.model ?? "default model"} ·{" "}
                                  {entry.state === "stale"
                                    ? "read-only"
                                    : entry.hasPendingInteraction
                                      ? "waiting for answer"
                                      : "active"}
                                </span>
                              </div>
                            </button>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                )
              })}
            </nav>
          )}
        </div>

        <div className="tree-footer">
          <span className="mono tree-footer-host">{host}</span>
          <span
            className={connection === "open" ? "pill live" : connection === "connecting" ? "pill stale" : "pill gone"}
            role="status"
          >
            {connectionLabel(connection)}
          </span>
        </div>
      </div>
    </aside>
  )
}
