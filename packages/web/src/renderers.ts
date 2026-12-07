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
  for (const renderer of renderers) {
    // A pair is claimed once: a second registration of the same `(kind, version)`
    // would otherwise shadow the first with an identical card.
    if (registry.some((entry) => entry.kind === renderer.kind && entry.version === renderer.version)) continue
    registry.push(renderer)
  }
  return registry
}

registerRenderers([questionnaire])
