import { renderer as questionnaire } from "@piswitch/ask-user-question-renderer"
import { interactionRenderers, type InteractionRenderer } from "./interactions"

/**
 * The renderers the web app ships, one per plugin `(kind, version)` pair. A
 * question with no entry falls back to the generic card, never to an empty
 * screen. They are imported statically, so the bundle needs no runtime plugin
 * loading.
 */
export function registerRenderers(
  renderers: InteractionRenderer[],
  registry: InteractionRenderer[] = interactionRenderers,
): InteractionRenderer[] {
  registry.push(...renderers)
  return registry
}

registerRenderers([questionnaire])
