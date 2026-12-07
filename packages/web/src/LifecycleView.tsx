import type { InstanceView } from "@piswitch/protocol"
import {
  LIFECYCLE_COMMANDS,
  commandSpec,
  type LifecycleAction,
  type LifecycleSheet,
  type PickerOption,
} from "./lifecycle"

export interface LifecycleCommandsProps {
  onCommand(action: LifecycleAction): void
}

/** The seven session lifecycle commands, always one click away from the pane header. */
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
  sheet: LifecycleSheet
  instance: InstanceView
  onConfirm(): void
  onPick(option: PickerOption): void
  onCancel(): void
}

/**
 * The one sheet behind the lifecycle commands: a confirmation where running the
 * command has a consequence, a picker where it needs a choice. It renders
 * nothing when closed, so the pane owns the whole stage while a command runs.
 */
export function LifecycleSheet({ sheet, instance, onConfirm, onPick, onCancel }: LifecycleSheetProps) {
  if (sheet.step === "closed") return null

  const spec = commandSpec(sheet.action)
  const title = sheet.step === "confirm" ? spec.confirmation!.title : (spec.picker?.title ?? spec.label)

  return (
    <div className="sheet-backdrop">
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="sheet-title">{title}</h2>
        <p className="sheet-target">
          {instance.name} · <span className="mono">{instance.cwd.label}</span>
        </p>

        {sheet.step === "confirm" ? (
          <>
            <p className="sheet-body">{spec.confirmation!.body}</p>
            <div className="sheet-actions">
              <button type="button" className="btn sheet-cancel" onClick={onCancel}>
                Cancel
              </button>
              <button
                type="button"
                className="btn sheet-confirm"
                data-tone={sheet.action === "quit" ? "danger" : "primary"}
                onClick={onConfirm}
              >
                {spec.confirmation!.confirmLabel}
              </button>
            </div>
          </>
        ) : null}

        {sheet.step === "pick" && sheet.status === "loading" ? (
          <p className="sheet-status" role="status">
            Asking the machine…
          </p>
        ) : null}

        {sheet.step === "pick" && sheet.status === "failed" ? (
          <p className="sheet-status" data-tone="error" role="status">
            {sheet.message}
          </p>
        ) : null}

        {sheet.step === "pick" && sheet.status === "ready" ? (
          sheet.options.length === 0 ? (
            <p className="sheet-status" role="status">
              {spec.picker!.empty}
            </p>
          ) : (
            <ul className="picker">
              {sheet.options.map((option) => (
                <li key={option.id}>
                  <button
                    type="button"
                    className="picker-option"
                    data-option={option.id}
                    data-depth={option.depth}
                    style={{ paddingLeft: `${0.75 + option.depth * 1.1}rem` }}
                    onClick={() => onPick(option)}
                  >
                    <span className="picker-label">{option.label}</span>
                    {option.detail ? <span className="picker-detail">{option.detail}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : null}

        {sheet.step === "pick" ? (
          <div className="sheet-actions">
            <button type="button" className="btn sheet-cancel" onClick={onCancel}>
              Cancel
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
