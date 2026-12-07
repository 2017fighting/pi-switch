import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent"

/**
 * The pi command that stands in for the browser's pointer to session control.
 *
 * pi hands `newSession`, `fork`, `switchSession`, `navigateTree` and `reload`
 * only to a registered command's handler — its own docs say calling them from an
 * event handler can deadlock, and the event context simply does not carry them.
 * So the extension registers this command and asks pi to run it; the handler
 * arrives with the command context and does the work. The cost is that the
 * command is visible in pi's `/` list in the terminal.
 */
export const LIFECYCLE_COMMAND = "piswitch-session"

export interface CommandContextRelay {
  /** pi's command handler body: run whatever the browser asked for, if anything. */
  handle(command: ExtensionCommandContext): Promise<void>
  /** Ask pi to run the registered command so its handler receives a command context. */
  run<T>(action: (command: ExtensionCommandContext) => Promise<T>): Promise<T>
}

export interface CommandContextRelayOptions {
  sendUserMessage(text: string, options: { expandPromptTemplates: boolean }): void
}

/**
 * Park one lifecycle action until pi dispatches the command.
 *
 * The dispatch is asynchronous and pi may defer it (it queues a prompt sent
 * while the agent is settling), so the returned promise resolves only once the
 * handler ran. A browser deadline covers the case where pi never dispatches.
 */
export function createCommandContextRelay(options: CommandContextRelayOptions): CommandContextRelay {
  let parked: { run(command: ExtensionCommandContext): Promise<void> } | undefined

  return {
    async handle(command) {
      const task = parked
      parked = undefined
      if (!task) return
      await task.run(command)
    },

    run<T>(action: (command: ExtensionCommandContext) => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        parked = {
          run: async (command) => {
            try {
              resolve(await action(command))
            } catch (error) {
              reject(error)
            }
          },
        }

        try {
          options.sendUserMessage(`/${LIFECYCLE_COMMAND}`, { expandPromptTemplates: true })
        } catch (error) {
          // pi refused to take the prompt, so nothing will ever collect the action.
          parked = undefined
          reject(error)
        }
      })
    },
  }
}
