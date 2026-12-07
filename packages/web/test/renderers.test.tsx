import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { InteractionCards } from "../src/InteractionCard"
import { rendererFor, type InteractionRenderer } from "../src/interactions"
import { registerRenderers } from "../src/renderers"

describe("the shipped renderer registry", () => {
  test("the questionnaire renderer is registered for the plugin's exact kind and version", () => {
    const renderer = rendererFor("@piswitch/ask-user-question:questionnaire", 1)
    expect(renderer).toBeDefined()
    expect(renderer?.kind).toBe("@piswitch/ask-user-question:questionnaire")
    expect(renderer?.version).toBe(1)
    expect(typeof renderer?.Component).toBe("function")
  })

  test("an unknown kind or a version the card was not written for falls back to the generic card", () => {
    expect(rendererFor("@piswitch/ask-user-question:questionnaire", 2)).toBeUndefined()
    expect(rendererFor("some-other-plugin:confirm", 1)).toBeUndefined()
  })

  test("registering is additive, and a pair is claimed once, so an import cannot duplicate a card", () => {
    const registry: InteractionRenderer[] = []
    const one: InteractionRenderer = { kind: "a:one", version: 1, Component: () => null }
    const sameAgain: InteractionRenderer = { kind: "a:one", version: 1, Component: () => null }
    const newer: InteractionRenderer = { kind: "a:one", version: 2, Component: () => null }
    registerRenderers([one, one, sameAgain, newer], registry)
    expect(registry).toEqual([one, newer])
  })
})

describe("the app's registry after renderers.ts has run", () => {
  test("the interaction card picks the questionnaire renderer for the plugin's question", () => {
    const html = renderToStaticMarkup(
      <InteractionCards
        cards={[
          {
            request: {
              interactionId: "interaction-1",
              kind: "@piswitch/ask-user-question:questionnaire",
              version: 1,
              payload: {
                questions: [
                  {
                    question: "Which colour?",
                    header: "Colour",
                    multiSelect: false,
                    options: [
                      { label: "Red", description: "warm" },
                      { label: "Blue", description: "cool" },
                    ],
                  },
                ],
              },
            },
          },
        ]}
        onSubmit={() => {}}
      />,
    )

    expect(html).toContain("Which colour?")
    expect(html).toContain("Red")
    // The generic card's raw-payload dump is not what drew this question.
    expect(html).not.toContain("interaction-payload")
  })
})
