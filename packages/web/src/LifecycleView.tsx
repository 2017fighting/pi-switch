import type { InstanceView } from "@piswitch/protocol"
import { useEffect, useRef } from "react"
import {
  LIFECYCLE_COMMANDS,
  commandSpec,
  type LifecycleAction,
  type LifecycleSheet as LifecycleSheetState,
  type PickerOption,
} from "./lifecycle"

export interface LifecycleCommandsProps {
  onCommand(action: LifecycleAction): void
}

/** The seven session lifecycle commands, shown inside the header Session menu. */
export function LifecycleCommands({ onCommand }: LifecycleCommandsProps) {
  return (
    <nav className="lifecycle-commands" aria-label="Session lifecycle">
      {LIFECYCLE_COMMANDS.map((command) => (
        <button
          key={command.action}
          type="button"
          className="lifecycle-command"
          data-action={command.action}
          data-tone={command.action === "quit" ? "danger" : undefined}
          title={command.name}
          onClick={() => onCommand(command.action)}
        >
          <code className="lifecycle-name">{command.name}</code>
          <span className="lifecycle-label">{command.label}</span>
        </button>
      ))}
    </nav>
  )
}

export interface LifecycleSheetProps {
  sheet: LifecycleSheetState
  instance: InstanceView
  onConfirm(): void
  onPick(option: PickerOption): void
  onCancel(): void
}

/**
 * Native modal `<dialog>` behind the lifecycle commands: modal on desktop and
 * bottom sheet on mobile (`<= 760px`), matching `prototype/index.html`.
 */
export function LifecycleSheet({ sheet, instance, onConfirm, onPick, onCancel }: LifecycleSheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const pickerRef = useRef<HTMLUListElement>(null)
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel
  const isOpen = sheet.step !== "closed"
  const isReadyPick = sheet.step === "pick" && sheet.status === "ready"

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (isOpen && !dialog.open && typeof dialog.showModal === "function") {
      dialog.showModal()
    } else if (!isOpen && dialog.open) {
      dialog.close()
    }
  }, [isOpen])

  useEffect(() => {
    if (!isReadyPick) return
    const current = pickerRef.current?.querySelector<HTMLElement>('[data-current="true"]')
    current?.scrollIntoView({ block: "nearest" })
  }, [isReadyPick])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog || !isOpen) return

    const onClose = () => {
      dialog.returnValue = ""
      onCancelRef.current()
    }
    dialog.addEventListener("close", onClose)

    // Progressive fallback for browsers lacking <dialog closedby="any">
    let removePointerFallback: (() => void) | undefined
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false
      const isOutside = (ev: PointerEvent) => {
        const r = dialog.getBoundingClientRect()
        return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom
      }
      const onDown = (ev: PointerEvent) => {
        pressedOutside = isOutside(ev)
      }
      const onUp = (ev: PointerEvent) => {
        if (pressedOutside && isOutside(ev)) dialog.close()
      }
      dialog.addEventListener("pointerdown", onDown)
      dialog.addEventListener("pointerup", onUp)
      removePointerFallback = () => {
        dialog.removeEventListener("pointerdown", onDown)
        dialog.removeEventListener("pointerup", onUp)
      }
    }

    return () => {
      dialog.removeEventListener("close", onClose)
      removePointerFallback?.()
    }
  }, [isOpen])

  if (sheet.step === "closed") return null

  const spec = commandSpec(sheet.action)
  const title = sheet.step === "confirm" ? spec.confirmation!.title : (spec.picker?.title ?? spec.label)
  const isDanger = sheet.action === "quit" || sheet.action === "new"

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      data-action={sheet.action}
      aria-labelledby="confirm-dialog-title"
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="confirm-inner">
        <div className="confirm-handle" aria-hidden="true" />
        <h1 className="confirm-title" id="confirm-dialog-title">
          {isDanger ? <span aria-hidden="true">⚠</span> : null}
          <span>{title}</span>
        </h1>

        {sheet.step === "confirm" ? (
          <>
            <p className="confirm-desc">{spec.confirmation!.body}</p>
            <div className={`confirm-target-box ${isDanger ? "is-danger" : ""}`.trim()}>
              {instance.name} · {instance.cwd.label}
            </div>
            <div className="confirm-actions">
              <button type="button" className="btn sheet-cancel" autoFocus onClick={onCancel}>
                Cancel
              </button>
              <button
                type="button"
                className={sheet.action === "quit" ? "btn danger sheet-confirm" : "btn primary sheet-confirm"}
                data-tone={sheet.action === "quit" ? "danger" : "primary"}
                onClick={onConfirm}
              >
                {spec.confirmation!.confirmLabel}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="confirm-target-box">
              {instance.name} · {instance.cwd.label}
            </div>

            {sheet.status === "loading" ? (
              <p className="sheet-status" role="status">
                Asking the machine…
              </p>
            ) : null}

            {sheet.status === "failed" ? (
              <p className="sheet-status" data-tone="error" role="status">
                {sheet.message}
              </p>
            ) : null}

            {sheet.status === "ready" ? (
              sheet.options.length === 0 ? (
                <p className="sheet-status" role="status">
                  {spec.picker!.empty}
                </p>
              ) : (
                <ul className="picker" ref={pickerRef}>
                  {sheet.options.map((option) => {
                    const indent = Math.min(option.indent ?? option.depth, 6)
                    const hasRichMeta = option.roleTag !== undefined || option.connector !== undefined
                    return (
                      <li key={option.id}>
                        <button
                          type="button"
                          className="picker-option"
                          data-option={option.id}
                          data-depth={option.depth}
                          data-indent={option.indent ?? option.depth}
                          data-active={option.active ? "true" : undefined}
                          data-current={option.isCurrent ? "true" : undefined}
                          style={{ paddingInlineStart: `${0.75 + indent * 1.05}rem` }}
                          onClick={() => onPick(option)}
                        >
                          {hasRichMeta ? (
                            <>
                              <span className="picker-row">
                                {option.connector ? (
                                  <span className="picker-connector" aria-hidden="true">
                                    {option.connector}
                                  </span>
                                ) : null}
                                {option.roleTag ? (
                                  <span className="picker-role" data-role={option.roleTag}>
                                    {option.roleTag}
                                  </span>
                                ) : null}
                                <span className="picker-label">{option.label}</span>
                                {option.isCurrent ? <span className="picker-badge">current</span> : null}
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="picker-label">{option.label}</span>
                              {option.detail ? <span className="picker-detail">{option.detail}</span> : null}
                            </>
                          )}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )
            ) : null}

            <div className="confirm-actions">
              <button type="button" className="btn sheet-cancel" autoFocus onClick={onCancel}>
                Cancel
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  )
}
