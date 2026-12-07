# PiSwitch Web Client Design Decisions (Issue #12)

> **Status:** Throwaway visual prototype for human-in-the-loop sign-off before building [#13](https://github.com/2017fighting/pi-switch/issues/13) and [#14](https://github.com/2017fighting/pi-switch/issues/14)–[#26](https://github.com/2017fighting/pi-switch/issues/26).  
> **Prototype entry point:** [`prototype/index.html`](./index.html) (open directly in any browser; zero build step, no server).

## 1. Component Library Choice

**Decision:** **Radix UI Primitives (`radix-ui`) + Tailwind CSS v4 with semantic CSS design tokens** (following the `shadcn/ui` ownership model, without heavy styled kits).

**Rationale:**  
PiSwitch's web client is a dense, keyboard-first developer workbench embedded inside a single compiled Bun binary, requiring accessible focus-trapped dialogs for eleven built-in commands and destructive confirmations (`/quit`, `/new`), nested tree navigation (`machine → cwd → instance`), keyboard-driven `/` and `@` composer popups, and mobile bottom-sheet ergonomics at 375 px without looking like a generic consumer dashboard. Using Radix UI Primitives gives us battle-tested WAI-ARIA behavior—focus containment, Escape/light-dismiss, `aria-activedescendant` combobox/menu navigation, tabs, radio/checkbox groups, and collapsible blocks—while Tailwind CSS v4 paired with semantic `light-dark()` design tokens keeps visual styling 100% under our control in a minimal bundle that tree-shakes cleanly for single-binary embedding. Heavier opinionated suites (MUI, Ant Design, Mantine) carry runtime style overhead and default aesthetics that fight a compact, terminal-adjacent transcript UI, whereas fully hand-rolling dialogs, popovers, and roving-tabindex tabs would introduce avoidable accessibility bugs across mobile and desktop browsers.

## 2. Visual System Summary

- **Aesthetic:** *Precision Ink* — crisp hairline borders, restrained elevation, zero decorative clutter, tabular monospace for paths/commands/tool payloads, and proportional sans-serif for assistant prose and question copy.
- **Themes:** Native `color-scheme: light dark` with `light-dark()` tokens (and `prefers-color-scheme: dark` + `forced-colors: active` fallbacks).
- **Color + Shape Pairing (WCAG 1.4.1):** Liveness and message origin never rely on color alone:
  - **Live:** Filled pulsing/solid emerald dot + `Live` label
  - **Stale:** Hollow amber ring + `Stale · read-only` badge + warning banner + disabled composer
  - **Gone:** Dashed slate/red icon + `Gone` departing row (transient exit state before removal from the tree)
  - **Origin markers:** `terminal`, `web`, and `extension` chips with distinct icons and labels

## 3. Acceptance Criteria Coverage

- [x] Component library chosen deliberately with a one-paragraph rationale (Section 1 above)
- [x] **Tree:** `machine → cwd → instance` showing **live**, **stale**, and **gone** states
- [x] **Transcript:** User messages with origin (`terminal` / `web` / `extension`), assistant markdown + code, tool call **collapsed** and **expanded** (with on-demand full-body trigger), **thinking** (collapsed by default, expandable), **image** (inline preview + inspect), and **error**
- [x] **Composer:** Live prompt/steer/queue/abort controls, disabled read-only state for stale instances, **`/`** command/skill/template popup, and **`@`** file path popup
- [x] **Interaction Card (all 5 shapes):**
  1. Single question (single-select + free-text row)
  2. Multi-select (checkboxes + free-text row together)
  3. Preview beside options (desktop side-by-side, 375 px stacked, long snippet safe)
  4. Note (per-question note + whole-form note + inline validation rejection)
  5. Review step (tabbed multi-question summary naming unanswered questions before submit)
- [x] **Destructive Confirm Sheet:** Native modal `<dialog>` for `/quit` (with `autofocus` on Cancel and clear warning that the terminal `pi` process will exit)
- [x] **Responsive & Themes:** Interactive **Desktop** and **375 px Mobile** views + **All Screens Gallery**, in both **Light** and **Dark** modes
