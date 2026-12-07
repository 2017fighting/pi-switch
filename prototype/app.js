(() => {
  const TREE_DATA = [
    {
      id: "machine-mac",
      name: "macbook-pro",
      meta: "2 live · 1 stale",
      cwds: [
        {
          path: "~/clone/pi-switch",
          instances: [
            {
              id: "inst-live-1",
              name: "refactor-wire-frames",
              state: "live",
              stateLabel: "Live",
              activity: "streaming · 1 question",
              model: "claude-sonnet-4",
              thinking: "high",
              pendingQuestion: true,
              streaming: true,
            },
            {
              id: "inst-live-2",
              name: "sdk-bus-tests",
              state: "live",
              stateLabel: "Live",
              activity: "idle · 14m",
              model: "claude-sonnet-4",
              thinking: "medium",
              pendingQuestion: false,
              streaming: false,
            },
          ],
        },
        {
          path: "~/work/billing-api",
          instances: [
            {
              id: "inst-stale-1",
              name: "auth-refactor",
              state: "stale",
              stateLabel: "Stale",
              activity: "missed 3 heartbeats · 2m",
              model: "gpt-5.2",
              thinking: "medium",
              pendingQuestion: false,
              streaming: false,
            },
          ],
        },
      ],
    },
    {
      id: "machine-tokyo",
      name: "devbox-tokyo",
      meta: "1 live · 1 gone",
      cwds: [
        {
          path: "~/services/edge-proxy",
          instances: [
            {
              id: "inst-live-3",
              name: "nginx-origin-check",
              state: "live",
              stateLabel: "Live",
              activity: "idle · 3m",
              model: "claude-opus-4",
              thinking: "high",
              pendingQuestion: false,
              streaming: false,
            },
            {
              id: "inst-gone-1",
              name: "migrate-redis-pool",
              state: "gone",
              stateLabel: "Gone",
              activity: "exited via /quit · leaving tree",
              model: "claude-sonnet-4",
              thinking: "low",
              pendingQuestion: false,
              streaming: false,
            },
          ],
        },
      ],
    },
  ];

  const SLASH_ITEMS = [
    { name: "/model", kind: "built-in", badge: "neutral", desc: "Switch active model for this instance" },
    { name: "/thinking", kind: "built-in", badge: "neutral", desc: "Set reasoning level (off · low · medium · high)" },
    { name: "/compact", kind: "built-in", badge: "neutral", desc: "Summarize older entries to reclaim context" },
    { name: "/new", kind: "built-in", badge: "neutral", desc: "Start a new session (ends current instance)" },
    { name: "/quit", kind: "built-in", badge: "gone", desc: "Terminate terminal pi process (asks confirm)" },
    { name: "/skill:tdd", kind: "skill", badge: "skill", desc: "Red-green-refactor workflow at agreed seams" },
    { name: "/review-pr", kind: "template", badge: "accent", desc: "Prompt template: structured PR review checklist" },
  ];

  const AT_ITEMS = [
    { path: "packages/server/src/hub.ts", match: "hub", meta: "184 lines · recent" },
    { path: "packages/protocol/src/frames.ts", match: "frames", meta: "142 lines · open" },
    { path: "packages/extension/src/index.ts", match: "extension", meta: "216 lines" },
    { path: "GLOSSARY.md", match: "GLOSSARY", meta: "75 lines · contract" },
  ];

  const state = {
    view: "workspace",
    viewport: "desktop",
    theme: getInitialTheme(),
    selectedInstanceId: "inst-live-1",
    popup: "none", // "none" | "slash" | "at"
    popupIndex: 0,
    cardShape: "preview", // "single" | "multi" | "preview" | "note" | "review" | "none"
    reviewTab: 2, // 0, 1, 2
    mobileTreeOpen: false,
    historyExpanded: false,
    toolFullLoaded: false,
    composerText: "",
    answers: {
      single: "frame-chunking",
      singleText: "",
      multi: new Set(["chunking", "origin-check"]),
      multiText: "Also cap max frame size at 1 MiB",
      preview: "radix-tokens",
      noteChoice: "force-deploy",
      notePerQuestion: "Drained active sockets first.",
      noteGlobal: "Verify Origin header allow-list before enabling.",
    },
  };

  function getInitialTheme() {
    const meta = document.querySelector('meta[name="color-scheme"]');
    return meta?.getAttribute("content") || "light dark";
  }

  function findInstance(id) {
    for (const machine of TREE_DATA) {
      for (const cwd of machine.cwds) {
        for (const inst of cwd.instances) {
          if (inst.id === id) return { machine, cwd, inst };
        }
      }
    }
    return findInstance("inst-live-1");
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function setTheme(nextTheme) {
    state.theme = nextTheme;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute("content", nextTheme);
    try {
      if (nextTheme === "light dark") {
        localStorage.removeItem("piswitch-proto-theme");
      } else {
        localStorage.setItem("piswitch-proto-theme", nextTheme);
      }
    } catch {}
    document.querySelectorAll("[data-theme-btn]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.themeBtn === nextTheme));
    });
  }

  function setView(nextView) {
    state.view = nextView;
    document.querySelectorAll("[data-view-btn]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.viewBtn === nextView));
    });

    const isWs = nextView === "workspace";
    document.getElementById("view-workspace").hidden = !isWs;
    document.getElementById("scenario-bar").hidden = !isWs;
    document.getElementById("viewport-toggle-group").hidden = !isWs;
    document.getElementById("view-gallery").hidden = nextView !== "gallery";
    document.getElementById("view-decisions").hidden = nextView !== "decisions";

    if (nextView === "gallery") renderGallery();
    if (nextView === "decisions") renderDecisions();
  }

  function setViewport(nextViewport) {
    state.viewport = nextViewport;
    document.getElementById("view-workspace").setAttribute("data-viewport", nextViewport);
    document.querySelectorAll("[data-viewport-btn]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.viewportBtn === nextViewport));
    });
  }

  function syncToolbarPressed() {
    document.querySelectorAll("[data-instance-select]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.instanceSelect === state.selectedInstanceId));
    });
    document.querySelectorAll("[data-popup-btn]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.popupBtn === state.popup));
    });
    document.querySelectorAll("[data-shape-btn]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.shapeBtn === state.cardShape));
    });
    document.querySelectorAll("[data-theme-btn]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.themeBtn === state.theme));
    });
  }

  function renderTreeMarkup(activeId) {
    return TREE_DATA.map((machine) => {
      const cwdsHtml = machine.cwds
        .map((cwd) => {
          const instsHtml = cwd.instances
            .map((inst) => {
              const isCurrent = inst.id === activeId;
              const stateCls = inst.state === "stale" ? "is-stale" : inst.state === "gone" ? "is-gone" : "";
              const badge =
                inst.state === "live"
                  ? inst.pendingQuestion
                    ? `<span class="pill accent">1 question</span>`
                    : `<span class="pill live">Live</span>`
                  : inst.state === "stale"
                    ? `<span class="pill stale">Stale</span>`
                    : `<span class="pill gone">Gone</span>`;
              return `
                <button
                  type="button"
                  class="instance-btn ${stateCls}"
                  data-tree-inst="${inst.id}"
                  ${isCurrent ? 'aria-current="true"' : ""}
                >
                  <div class="instance-top">
                    <span class="instance-name">
                      <span class="status-dot ${inst.state}" aria-hidden="true"></span>
                      <span class="instance-name-text">${escapeHtml(inst.name)}</span>
                    </span>
                    ${badge}
                  </div>
                  <div class="instance-meta">
                    <span>${escapeHtml(inst.activity)}</span>
                  </div>
                </button>
              `;
            })
            .join("");

          return `
            <div class="cwd-group">
              <div class="cwd-label" title="${escapeHtml(cwd.path)}">
                <span aria-hidden="true">↳</span>
                <span>${escapeHtml(cwd.path)}</span>
              </div>
              ${instsHtml}
            </div>
          `;
        })
        .join("");

      return `
        <div class="machine-group" role="group" aria-label="Machine ${escapeHtml(machine.name)}">
          <div class="machine-row">
            <span class="machine-name">
              <span aria-hidden="true">▣</span>
              <span>${escapeHtml(machine.name)}</span>
            </span>
            <span class="muted">${escapeHtml(machine.meta)}</span>
          </div>
          ${cwdsHtml}
        </div>
      `;
    }).join("");
  }

  function renderTree() {
    const rail = document.getElementById("tree-rail");
    const main = document.getElementById("main-pane");
    const wasOpen = rail.classList.contains("is-mobile-open");
    rail.classList.toggle("is-mobile-open", state.mobileTreeOpen);
    if (state.mobileTreeOpen) {
      rail.setAttribute("role", "dialog");
      rail.setAttribute("aria-modal", "true");
      main.inert = true;
    } else {
      rail.removeAttribute("role");
      rail.removeAttribute("aria-modal");
      main.inert = false;
    }
    document.getElementById("tree-scroll").innerHTML = renderTreeMarkup(state.selectedInstanceId);
    if (state.mobileTreeOpen && !wasOpen) {
      document.getElementById("close-mobile-tree")?.focus();
    } else if (!state.mobileTreeOpen && wasOpen) {
      document.getElementById("open-mobile-tree")?.focus();
    }
  }

  function renderHeader() {
    const { machine, cwd, inst } = findInstance(state.selectedInstanceId);
    const pillClass = inst.state;
    const pillText =
      inst.state === "live"
        ? inst.streaming
          ? "Live · streaming"
          : "Live"
        : inst.state === "stale"
          ? "Stale · read-only"
          : "Gone · exited";

    document.getElementById("ws-header").innerHTML = `
      <div class="ws-header-left">
        <button type="button" class="mobile-tree-btn" id="open-mobile-tree" aria-label="Open instance tree" aria-expanded="${state.mobileTreeOpen}">☰</button>
        <div class="ws-breadcrumb">
          <div class="ws-title-row">
            <span class="status-dot ${inst.state}" aria-hidden="true"></span>
            <h1 class="ws-instance-title">${escapeHtml(inst.name)}</h1>
            <span class="pill ${pillClass}">${pillText}</span>
          </div>
          <div class="ws-path-sub">${escapeHtml(machine.name)} · ${escapeHtml(cwd.path)}</div>
        </div>
      </div>
      <div class="ws-header-right">
        <span class="pill neutral mono ws-model-chip">${escapeHtml(inst.model)} · ${escapeHtml(inst.thinking)}</span>
        <button type="button" class="btn danger-soft" id="header-quit-btn" ${inst.state !== "live" ? "disabled" : ""}>Quit pi</button>
      </div>
    `;
  }

  function buildSampleDiagramSvg() {
    return `
      <svg viewBox="0 0 640 280" role="img" aria-label="Captured frame size and throughput benchmark chart" xmlns="http://www.w3.org/2000/svg">
        <g aria-hidden="true">
          <rect width="640" height="280" rx="8" fill="#11151d"/>
          <rect x="20" y="20" width="600" height="240" rx="6" fill="#171d28" stroke="#2d3748"/>
          <text x="40" y="52" fill="#e2e8f0" font-family="monospace" font-size="14" font-weight="700">PiSwitch Wire Benchmark · 64 KiB chunk threshold</text>
          <text x="40" y="74" fill="#94a3b8" font-family="monospace" font-size="11">p99 frame relay latency (ms) across 120 KB tool output</text>
          <rect x="40" y="102" width="140" height="24" rx="4" fill="#3b82f6"/>
          <text x="192" y="119" fill="#cbd5e1" font-family="monospace" font-size="12">Chunked (64 KiB) · 14.2 ms</text>
          <rect x="40" y="142" width="380" height="24" rx="4" fill="#f59e0b"/>
          <text x="432" y="159" fill="#cbd5e1" font-family="monospace" font-size="12">Unchunked · 48.6 ms</text>
          <rect x="40" y="182" width="96" height="24" rx="4" fill="#10b981"/>
          <text x="148" y="199" fill="#cbd5e1" font-family="monospace" font-size="12">Per-msg deflate · 9.8 ms</text>
          <text x="40" y="240" fill="#64748b" font-family="monospace" font-size="11">Origin: macbook-pro · captured by extension screenshot tool</text>
        </g>
      </svg>
    `;
  }

  function renderTranscriptItemsHtml(compact = false) {
    const olderHtml = state.historyExpanded
      ? `
        <article class="msg-card msg-user">
          <div class="msg-header">
            <span class="msg-role">User <span class="origin-tag extension">from extension</span></span>
            <span class="mono">entry #0141 · 14:12:04</span>
          </div>
          <div class="msg-body"><p>Restored snapshot from ring (last 64 entries) after reconnect inside grace period.</p></div>
        </article>
      `
      : "";

    return `
      ${
        compact
          ? ""
          : `<button type="button" class="history-pager" id="history-pager-btn">${
              state.historyExpanded ? "Showing earlier entries (#0141 loaded)" : "↑ Load earlier history (48 older entries)"
            }</button>`
      }
      ${olderHtml}
      <article class="msg-card msg-user">
        <div class="msg-header">
          <span class="msg-role">User <span class="origin-tag terminal">from terminal</span></span>
          <span class="mono">entry #0184 · 14:21:08</span>
        </div>
        <div class="msg-body">
          <p>Wire the chunking threshold into the server hub and run the socket tests. Ask me before changing the max frame limit.</p>
        </div>
      </article>

      <details class="disclosure-block thinking-block">
        <summary>
          <span class="disclosure-summary-left">
            <span class="disclosure-chevron" aria-hidden="true">▸</span>
            <strong>Thinking</strong>
            <span class="muted">· collapsed by default · 1,420 tokens</span>
          </span>
          <span class="pill neutral">Expand</span>
        </summary>
        <div class="disclosure-body">
          <p class="thinking-copy">
            The protocol spec chunks any frame over 64 KiB, including oversized plugin payloads and snapshot reads.
            I should check <code>packages/protocol/src/frames.ts</code> for the existing constant, verify backpressure pause thresholds in the hub, and raise an interaction card before altering the hard ceiling.
          </p>
        </div>
      </details>

      <details class="disclosure-block">
        <summary>
          <span class="disclosure-summary-left">
            <span class="disclosure-chevron" aria-hidden="true">▸</span>
            <span class="mono">Read</span>
            <span class="mono muted">packages/protocol/src/frames.ts</span>
          </span>
          <span class="tool-status">✓ 142 lines · 18 ms</span>
        </summary>
        <div class="disclosure-body">
          <pre role="region" aria-label="Read output for frames.ts" tabindex="0"><code>export const CHUNK_THRESHOLD_BYTES = 64 * 1024;
export const MAX_FRAME_BYTES = 1024 * 1024; // 1 MiB hard ceiling</code></pre>
        </div>
      </details>

      <details class="disclosure-block" open>
        <summary>
          <span class="disclosure-summary-left">
            <span class="disclosure-chevron" aria-hidden="true">▸</span>
            <span class="mono">Bash</span>
            <span class="mono muted">bun test packages/server</span>
          </span>
          <span class="tool-status">✓ 14 passed · 312 ms</span>
        </summary>
        <div class="disclosure-body">
          <pre role="region" aria-label="Bash test output" tabindex="0"><code>bun test v1.4.4
✓ wire > chunks frames above 64 KiB and reassembles in order [14ms]
✓ wire > pauses fan-out on backpressure and drops slow web client [42ms]
✓ wire > rejects browser upgrade with mismatched Origin [5ms]
${state.toolFullLoaded ? "✓ wire > reconciles pending interactions after stale reconnect [19ms]\n✓ wire > marks instance gone after 5m grace period [11ms]\n14 pass, 0 fail across 3 files." : "... [output capped at 4 KiB on initial snapshot]"}</code></pre>
          <div class="cap-bar">
            <span>${state.toolFullLoaded ? "Full output loaded (42.4 KB)" : "Showing first 3 of 14 test lines (42.4 KB total)"}</span>
            ${
              compact
                ? ""
                : `<button type="button" class="chip-btn" id="load-full-tool-btn">${
                    state.toolFullLoaded ? "Collapse extra output" : "Load full output (42 KB)"
                  }</button>`
            }
          </div>
        </div>
      </details>

      <article class="msg-card">
        <div class="msg-header">
          <span class="msg-role">Assistant</span>
          <span class="mono">streaming · claude-sonnet-4</span>
        </div>
        <div class="msg-body">
          <p>
            The chunking path in <code>packages/server/src/hub.ts</code> is wired and all 14 wire-seam tests pass.
            Before bumping <code>MAX_FRAME_BYTES</code>, here is the frame layout currently shared by both hops:
          </p>
          <div class="code-block">
            <div class="code-block-head"><span>packages/protocol/src/frames.ts</span><span>TypeScript</span></div>
            <pre role="region" aria-label="TypeScript snippet from frames.ts" tabindex="0"><code>export interface TransportChunkFrame {
  v: 1;
  type: "transport.chunk";
  chunkId: string;
  index: number;
  total: number;
  data: string;
}</code></pre>
          </div>
        </div>
      </article>

      <article class="msg-card msg-user">
        <div class="msg-header">
          <span class="msg-role">User <span class="origin-tag web">from web</span></span>
          <span class="mono">entry #0188 · started · @packages/server/src/hub.ts</span>
        </div>
        <div class="msg-body">
          <p>Also attach the latest latency capture so I can verify chunk overhead on mobile.</p>
        </div>
      </article>

      <figure class="image-entry">
        ${buildSampleDiagramSvg()}
        <figcaption>
          <span>benchmark-chunking.png · 1280×560</span>
          <span class="pill neutral">On-demand media</span>
        </figcaption>
      </figure>

      <div class="error-entry" role="status">
        <span aria-hidden="true">⚠</span>
        <div>
          <strong>Command refused: /login</strong>
          <span>Provider login must run in the terminal so credentials never traverse the server or browser.</span>
        </div>
      </div>
    `;
  }

  function renderTranscript() {
    const { inst } = findInstance(state.selectedInstanceId);
    const scroll = document.getElementById("transcript-scroll");

    let banner = "";
    if (inst.state === "stale") {
      banner = `
        <div class="state-banner stale" role="status">
          <span><strong>Stale · read-only</strong> — Heartbeats stopped 2m ago (grace period: 3m remaining). Commands disabled until reconnect.</span>
          <span class="pill stale">Read-only</span>
        </div>
      `;
    } else if (inst.state === "gone") {
      banner = `
        <div class="state-banner gone" role="status">
          <span><strong>Gone</strong> — This instance exited via <code>/quit</code> and is leaving the tree. Switch to a live instance.</span>
          <button type="button" class="btn" id="jump-live-btn">Switch to live instance</button>
        </div>
      `;
    }

    const existingBanner = document.getElementById("active-state-banner");
    if (existingBanner) existingBanner.remove();
    if (banner) {
      const header = document.getElementById("ws-header");
      const wrap = document.createElement("div");
      wrap.id = "active-state-banner";
      wrap.innerHTML = banner;
      header.insertAdjacentElement("afterend", wrap.firstElementChild);
      document.getElementById("ws-header").nextElementSibling.id = "active-state-banner";
    }

    scroll.innerHTML = `<div class="transcript-inner">${renderTranscriptItemsHtml(false)}</div>`;
  }

  function buildInteractionCardHtml(shape, interactive = true) {
    if (shape === "none") return "";

    const shapeNames = {
      single: "1 / 5 · Single Question",
      multi: "2 / 5 · Multi-select + Text",
      preview: "3 / 5 · Preview Beside Options",
      note: "4 / 5 · Notes + Validation Error",
      review: "5 / 5 · Tabbed Review Step",
    };

    const tabsHtml =
      shape === "review"
        ? `
          <div class="ic-tabs" role="tablist" aria-label="Questionnaire sections">
            <button type="button" class="ic-tab" role="tab" aria-selected="${state.reviewTab === 0}" data-review-tab="0">
              <span class="status-dot live" aria-hidden="true"></span>1. Transport
            </button>
            <button type="button" class="ic-tab" role="tab" aria-selected="${state.reviewTab === 1}" data-review-tab="1">
              <span class="status-dot stale" aria-hidden="true"></span>2. Auth
            </button>
            <button type="button" class="ic-tab" role="tab" aria-selected="${state.reviewTab === 2}" data-review-tab="2">
              3. Review
            </button>
          </div>
        `
        : "";

    let bodyHtml = "";
    let footerRight = `
      <button type="button" class="btn" data-ic-cancel>Decline</button>
      <button type="button" class="btn primary" data-ic-submit>Submit answer</button>
    `;

    if (shape === "single") {
      bodyHtml = `
        <h2 class="ic-question-title">Which chunking ceiling should v1 enforce?</h2>
        <div class="ic-options" role="radiogroup" aria-label="Chunking ceiling">
          <label class="ic-option">
            <input type="radio" name="ic-single-${interactive}" value="frame-chunking" ${state.answers.single === "frame-chunking" ? "checked" : ""}>
            <span>
              <strong>1 MiB max frame · 64 KiB chunks</strong>
              <span class="ic-option-desc">Balanced for mobile links and plugin question payloads</span>
            </span>
          </label>
          <label class="ic-option">
            <input type="radio" name="ic-single-${interactive}" value="strict-256k" ${state.answers.single === "strict-256k" ? "checked" : ""}>
            <span>
              <strong>256 KiB max frame · 32 KiB chunks</strong>
              <span class="ic-option-desc">Tighter memory cap on slow cellular connections</span>
            </span>
          </label>
          <label class="ic-option">
            <input type="radio" name="ic-single-${interactive}" value="large-4m" ${state.answers.single === "large-4m" ? "checked" : ""}>
            <span>
              <strong>4 MiB max frame · 128 KiB chunks</strong>
              <span class="ic-option-desc">Allows larger inline images without on-demand paging</span>
            </span>
          </label>
        </div>
        <div class="ic-freetext">
          <label class="ic-label" for="ic-single-text-${interactive}">Custom answer (optional)</label>
          <input class="ic-input" id="ic-single-text-${interactive}" type="text" placeholder="Or type a custom threshold..." value="${escapeHtml(state.answers.singleText)}">
        </div>
      `;
    } else if (shape === "multi") {
      const has = (k) => state.answers.multi.has(k);
      bodyHtml = `
        <h2 class="ic-question-title">Which transport safeguards should ship in this pass?</h2>
        <div class="ic-options" role="group" aria-label="Transport safeguards">
          <label class="ic-option">
            <input type="checkbox" value="chunking" ${has("chunking") ? "checked" : ""}>
            <span>
              <strong>Chunk frames over 64 KiB</strong>
              <span class="ic-option-desc">Splits large plugin payloads and snapshot frames</span>
            </span>
          </label>
          <label class="ic-option">
            <input type="checkbox" value="backpressure" ${has("backpressure") ? "checked" : ""}>
            <span>
              <strong>Pause &amp; drop slow subscribers</strong>
              <span class="ic-option-desc">Protects server memory when one browser tab stalls</span>
            </span>
          </label>
          <label class="ic-option">
            <input type="checkbox" value="origin-check" ${has("origin-check") ? "checked" : ""}>
            <span>
              <strong>Validate browser Origin on upgrade</strong>
              <span class="ic-option-desc">Prevents cross-site WebSocket hijacking on loopback</span>
            </span>
          </label>
        </div>
        <div class="ic-freetext">
          <label class="ic-label" for="ic-multi-text-${interactive}">Additional free-text requirement (combined with checked items)</label>
          <input class="ic-input" id="ic-multi-text-${interactive}" type="text" value="${escapeHtml(state.answers.multiText)}">
        </div>
      `;
    } else if (shape === "preview") {
      bodyHtml = `
        <h2 class="ic-question-title">Pick the web client component &amp; token strategy</h2>
        <div class="ic-split">
          <div class="ic-options" role="radiogroup" aria-label="Component strategy">
            <label class="ic-option">
              <input type="radio" name="ic-preview-${interactive}" value="radix-tokens" ${state.answers.preview === "radix-tokens" ? "checked" : ""}>
              <span>
                <strong>Radix UI + Tailwind v4 tokens</strong>
                <span class="ic-option-desc">Accessible dialogs, tabs, popovers + tiny embed size</span>
              </span>
            </label>
            <label class="ic-option">
              <input type="radio" name="ic-preview-${interactive}" value="mantine" ${state.answers.preview === "mantine" ? "checked" : ""}>
              <span>
                <strong>Mantine UI kit</strong>
                <span class="ic-option-desc">Batteries included, larger CSS &amp; runtime footprint</span>
              </span>
            </label>
            <label class="ic-option">
              <input type="radio" name="ic-preview-${interactive}" value="hand-rolled" ${state.answers.preview === "hand-rolled" ? "checked" : ""}>
              <span>
                <strong>Hand-rolled primitives</strong>
                <span class="ic-option-desc">Zero deps, manual focus trap &amp; ARIA maintenance</span>
              </span>
            </label>
          </div>

          <div class="ic-preview-pane">
            <div class="ic-preview-head">
              <span>Preview: tokens.css (scrollable)</span>
              <span>Option 1</span>
            </div>
            <div class="ic-preview-scroll" role="region" aria-label="Preview of tokens.css" tabindex="0">
              <pre><code>:root {
  color-scheme: light dark;
  --bg-canvas: light-dark(#f7f8fa, #0c0e12);
  --bg-surface: light-dark(#ffffff, #13161c);
  --accent: light-dark(#1d4ed8, #60a5fa);
  --live: light-dark(#047857, #34d399);
  --stale: light-dark(#9a5200, #fbbf24);
}
/* Long preview snippets stay bounded with overflow: auto
   so narrow 375 px screens and tall diffs never break layout. */
dialog.confirm:modal {
  overscroll-behavior: contain;
}</code></pre>
            </div>
          </div>
        </div>
        <div class="ic-freetext">
          <label class="ic-label" for="ic-preview-text-${interactive}">Custom answer (optional)</label>
          <input class="ic-input" id="ic-preview-text-${interactive}" type="text" placeholder="Or suggest another library...">
        </div>
      `;
    } else if (shape === "note") {
      bodyHtml = `
        <h2 class="ic-question-title">Confirm rollout policy for stale grace-period eviction</h2>
        <div class="ic-validation-err" role="alert">
          <span aria-hidden="true">✗</span>
          <span><strong>Validation failed:</strong> Plugin requires a rollback note of at least 40 characters when "Force evict immediately" is selected. Your input was preserved.</span>
        </div>
        <div class="ic-options" role="radiogroup" aria-label="Eviction policy">
          <label class="ic-option">
            <input type="radio" name="ic-note-${interactive}" value="force-deploy" checked>
            <span>
              <strong>Force evict immediately after 3 missed heartbeats</strong>
              <span class="ic-option-desc">Skips the 5-minute stale grace window</span>
            </span>
          </label>
          <label class="ic-option">
            <input type="radio" name="ic-note-${interactive}" value="keep-grace">
            <span>
              <strong>Keep 5-minute stale grace period</strong>
              <span class="ic-option-desc">Allows brief network drops to resume cleanly</span>
            </span>
          </label>
        </div>
        <div class="ic-freetext">
          <label class="ic-label" for="ic-note-q-${interactive}">Note for this question</label>
          <input class="ic-input" id="ic-note-q-${interactive}" type="text" value="${escapeHtml(state.answers.notePerQuestion)}">
        </div>
        <div class="ic-freetext">
          <label class="ic-label" for="ic-note-all-${interactive}">Whole-questionnaire note (sent with all answers)</label>
          <textarea class="ic-textarea" id="ic-note-all-${interactive}" rows="2">${escapeHtml(state.answers.noteGlobal)}</textarea>
        </div>
      `;
    } else if (shape === "review") {
      if (state.reviewTab === 0) {
        bodyHtml = `
          <h2 class="ic-question-title">1. Which chunking ceiling should v1 enforce?</h2>
          <div class="ic-options" role="radiogroup" aria-label="Transport chunking ceiling">
            <label class="ic-option">
              <input type="radio" name="ic-rev-0-${interactive}" value="frame-chunking" checked>
              <span><strong>1 MiB max frame · 64 KiB chunks</strong></span>
            </label>
            <label class="ic-option">
              <input type="radio" name="ic-rev-0-${interactive}" value="strict-256k">
              <span><strong>256 KiB max frame · 32 KiB chunks</strong></span>
            </label>
          </div>
          <div class="ic-freetext">
            <label class="ic-label" for="ic-rev-note0-${interactive}">Note for question 1</label>
            <input class="ic-input" id="ic-rev-note0-${interactive}" type="text" value="${escapeHtml(state.answers.notePerQuestion)}">
          </div>
        `;
      } else if (state.reviewTab === 1) {
        bodyHtml = `
          <h2 class="ic-question-title">2. Which Origins should the browser hop allow?</h2>
          <div class="ic-options" role="group" aria-label="Origin allow-list">
            <label class="ic-option">
              <input type="checkbox" value="same-origin">
              <span><strong>Server's own Origin only (default)</strong></span>
            </label>
            <label class="ic-option">
              <input type="checkbox" value="extra-allowlist">
              <span><strong>Include --allow-origin proxy list</strong></span>
            </label>
          </div>
          <div class="ic-freetext">
            <label class="ic-label" for="ic-rev-text1-${interactive}">Custom origin or free-text answer</label>
            <input class="ic-input" id="ic-rev-text1-${interactive}" type="text" placeholder="e.g. https://pi.example.internal">
          </div>
        `;
      } else {
        bodyHtml = `
          <h2 class="ic-question-title">Review your answers before sending to terminal</h2>
          <div class="ic-review-list">
            <div class="ic-review-row">
              <div>
                <strong>1. Transport</strong>
                <div class="muted">1 MiB max frame · 64 KiB chunks · Note: "Drained active sockets first."</div>
              </div>
              <span class="pill live">Answered</span>
            </div>
            <div class="ic-review-row is-missing">
              <div>
                <strong>2. Auth (Origin allow-list)</strong>
                <div style="color: var(--stale);">Unanswered — open tab 2 to answer or leave blank if optional</div>
              </div>
              <span class="pill stale">Unanswered</span>
            </div>
          </div>
          <div class="ic-freetext">
            <label class="ic-label" for="ic-review-note-${interactive}">Whole-form note</label>
            <textarea class="ic-textarea" id="ic-review-note-${interactive}" rows="2">${escapeHtml(state.answers.noteGlobal)}</textarea>
          </div>
        `;
      }
      footerRight = `
        <button type="button" class="btn" data-ic-cancel>Cancel</button>
        <button type="button" class="btn primary" data-ic-submit>Submit all answers</button>
      `;
    }

    return `
      <div class="interaction-card" role="group" aria-label="Plugin interaction card">
        <div class="ic-head">
          <div class="ic-head-left">
            <span class="pill skill">ask-user-question</span>
            <span>${shapeNames[shape]}</span>
          </div>
          <span class="muted mono">id: ix-8f2c · either window</span>
        </div>
        ${tabsHtml}
        <div class="ic-body">
          ${bodyHtml}
        </div>
        <div class="ic-foot">
          <span class="muted" style="font-size: 0.72rem;">First answer wins — terminal dialog closes automatically</span>
          <div class="composer-btns">${footerRight}</div>
        </div>
      </div>
    `;
  }

  function renderInteractionDock() {
    const { inst } = findInstance(state.selectedInstanceId);
    const dock = document.getElementById("interaction-dock");
    if (inst.state !== "live" || state.cardShape === "none") {
      dock.innerHTML = "";
      return;
    }
    dock.innerHTML = buildInteractionCardHtml(state.cardShape, true);
  }

  function buildPopupHtml(kind, inlineDemo = false) {
    if (kind === "slash") {
      const rows = SLASH_ITEMS.map((item, idx) => {
        const selected = idx === (inlineDemo ? 1 : state.popupIndex % SLASH_ITEMS.length);
        return `
          <li class="completion-item" role="option" aria-selected="${selected}" data-pick-slash="${escapeHtml(item.name)}">
            <div class="completion-item-main">
              <span class="completion-name">${escapeHtml(item.name)}</span>
              <span class="completion-desc">${escapeHtml(item.desc)}</span>
            </div>
            <span class="pill ${item.badge}">${escapeHtml(item.kind)}</span>
          </li>
        `;
      }).join("");

      return `
        <div class="completion-popup ${inlineDemo ? "is-inline-demo" : ""}" role="listbox" aria-label="Slash command completions">
          <div class="completion-head">
            <span>Commands, skills &amp; templates (pushed from extension)</span>
            <span class="mono">/</span>
          </div>
          <ul class="completion-list">${rows}</ul>
          <div class="completion-foot">
            <span>↑↓ select</span>
            <span>Tab complete</span>
            <span>Enter run</span>
            <span>Esc dismiss</span>
          </div>
        </div>
      `;
    }

    if (kind === "at") {
      const rows = AT_ITEMS.map((item, idx) => {
        const selected = idx === (inlineDemo ? 0 : state.popupIndex % AT_ITEMS.length);
        const parts = item.path.split(item.match);
        const highlighted =
          parts.length > 1
            ? `${escapeHtml(parts[0])}<span class="completion-match">${escapeHtml(item.match)}</span>${escapeHtml(parts.slice(1).join(item.match))}`
            : escapeHtml(item.path);
        return `
          <li class="completion-item" role="option" aria-selected="${selected}" data-pick-at="@${escapeHtml(item.path)}">
            <div class="completion-item-main">
              <span class="completion-name">${highlighted}</span>
            </div>
            <span class="muted">${escapeHtml(item.meta)}</span>
          </li>
        `;
      }).join("");

      return `
        <div class="completion-popup ${inlineDemo ? "is-inline-demo" : ""}" role="listbox" aria-label="File path completions">
          <div class="completion-head">
            <span>Files under ~/clone/pi-switch (queried on demand)</span>
            <span class="mono">@hub</span>
          </div>
          <ul class="completion-list">${rows}</ul>
          <div class="completion-foot">
            <span>↑↓ select</span>
            <span>Tab / Enter insert path</span>
            <span>Esc dismiss</span>
          </div>
        </div>
      `;
    }

    return "";
  }

  function renderComposer() {
    const { inst } = findInstance(state.selectedInstanceId);
    const disabled = inst.state !== "live";
    const popupHtml = disabled ? "" : buildPopupHtml(state.popup, false);

    const placeholder =
      inst.state === "live"
        ? "Message pi, type / for commands & skills, or @ to attach files..."
        : inst.state === "stale"
          ? "Read-only while instance is stale — waiting for heartbeat..."
          : "Instance is gone — pick a live instance from the tree";

    const actionButtons = inst.streaming
      ? `
        <button type="button" class="btn danger-soft" id="abort-btn" ${disabled ? "disabled" : ""}>Abort</button>
        <button type="button" class="btn" id="queue-btn" ${disabled ? "disabled" : ""}>Queue follow-up</button>
        <button type="button" class="btn primary" id="steer-btn" ${disabled ? "disabled" : ""}>Steer</button>
      `
      : `<button type="button" class="btn primary" id="send-btn" ${disabled ? "disabled" : ""}>Send</button>`;

    document.getElementById("composer-wrap").innerHTML = `
      <div class="composer-inner">
        ${popupHtml}
        <div class="composer-box ${disabled ? "is-disabled" : ""}">
          <textarea
            id="composer-input"
            class="composer-textarea"
            rows="2"
            aria-label="Composer input"
            placeholder="${escapeHtml(placeholder)}"
            ${disabled ? "disabled" : ""}
          >${escapeHtml(state.composerText)}</textarea>
          <div class="composer-actions">
            <div class="composer-hints">
              <span class="mono">/</span><span>commands</span>
              <span>·</span>
              <span class="mono">@</span><span>files</span>
              <span>·</span>
              <span>${escapeHtml(inst.model)} (${escapeHtml(inst.thinking)})</span>
            </div>
            <div class="composer-btns">${actionButtons}</div>
          </div>
        </div>
      </div>
    `;
  }

  function openConfirmDialog() {
    const { machine, cwd, inst } = findInstance(state.selectedInstanceId);
    const dialog = document.getElementById("confirm-dialog");
    document.getElementById("confirm-target-box").textContent = `${machine.name} · ${cwd.path} · ${inst.name}`;
    dialog.classList.toggle("is-mobile-sheet", state.viewport === "mobile");
    if (!dialog.open) dialog.showModal();
  }

  function renderWorkspace() {
    renderTree();
    renderHeader();
    renderTranscript();
    renderInteractionDock();
    renderComposer();
    syncToolbarPressed();
  }

  function renderGalleryCard(themeScope, label, innerHtml, mobile = false) {
    return `
      <div class="${themeScope} ${mobile ? "mobile-frame-card" : "gallery-card"}">
        <div class="gallery-card-label">
          <span>${escapeHtml(label)}</span>
          <span>${themeScope === "theme-scope-dark" ? "Dark" : "Light"}${mobile ? " · 375 px" : " · Desktop"}</span>
        </div>
        <div class="gallery-card-body">${innerHtml}</div>
      </div>
    `;
  }

  function renderGallery() {
    const gallery = document.getElementById("view-gallery");
    const treeHtml = renderTreeMarkup("inst-live-1");
    const confirmCardHtml = `
      <div class="confirm-inner" style="background: var(--bg-surface); border: 1px solid var(--border-strong); border-radius: var(--radius-lg);">
        <div class="confirm-handle" aria-hidden="true" style="display: block;"></div>
        <h3 class="confirm-title"><span aria-hidden="true">⚠</span><span>End terminal pi?</span></h3>
        <p class="confirm-desc">Running <code>/quit</code> terminates the local <code>pi</code> process. The instance leaves the tree as <strong>gone</strong>.</p>
        <div class="confirm-target-box">macbook-pro · ~/clone/pi-switch · refactor-wire-frames</div>
        <div class="confirm-actions">
          <button type="button" class="btn">Cancel</button>
          <button type="button" class="btn danger">End terminal pi</button>
        </div>
      </div>
    `;

    gallery.innerHTML = `
      <div class="gallery-wrap">
        <section class="gallery-section">
          <div class="gallery-section-head">
            <h2>1. Tree: Machine → cwd → Instance (Live, Stale, Gone)</h2>
            <span class="muted">Light + Dark side-by-side</span>
          </div>
          <div class="gallery-grid-2">
            ${renderGalleryCard("theme-scope-light", "Tree Navigation", treeHtml)}
            ${renderGalleryCard("theme-scope-dark", "Tree Navigation", treeHtml)}
          </div>
        </section>

        <section class="gallery-section">
          <div class="gallery-section-head">
            <h2>2. Transcript Entries (Origin, Thinking, Tool Collapsed + Expanded, Image, Error)</h2>
            <span class="muted">Desktop Light vs 375 px Mobile Dark</span>
          </div>
          <div class="gallery-grid-2">
            ${renderGalleryCard("theme-scope-light", "Transcript Stream", renderTranscriptItemsHtml(true))}
            ${renderGalleryCard("theme-scope-dark", "Transcript Stream", renderTranscriptItemsHtml(true), true)}
          </div>
        </section>

        <section class="gallery-section">
          <div class="gallery-section-head">
            <h2>3. Composer Completion Popups (/ and @)</h2>
            <span class="muted">Commands/Skills/Templates + On-demand File Paths</span>
          </div>
          <div class="gallery-grid-2">
            ${renderGalleryCard("theme-scope-light", "/ Command & Skill Popup", buildPopupHtml("slash", true))}
            ${renderGalleryCard("theme-scope-dark", "@ File Path Popup", buildPopupHtml("at", true))}
          </div>
        </section>

        <section class="gallery-section">
          <div class="gallery-section-head">
            <h2>4. Interaction Card — All 5 Shapes (Desktop + 375 px Mobile, Light + Dark)</h2>
            <span class="muted">Single, Multi-select, Preview beside options, Notes + Validation, Review step</span>
          </div>
          <div class="gallery-grid-2">
            ${renderGalleryCard("theme-scope-light", "Shape 1 · Single Question", buildInteractionCardHtml("single", false))}
            ${renderGalleryCard("theme-scope-dark", "Shape 2 · Multi-select + Text", buildInteractionCardHtml("multi", false))}
            ${renderGalleryCard("theme-scope-light", "Shape 3 · Preview Beside Options (Desktop)", buildInteractionCardHtml("preview", false))}
            ${renderGalleryCard("theme-scope-dark", "Shape 3 · Preview Stacked (375 px Mobile)", buildInteractionCardHtml("preview", false), true)}
            ${renderGalleryCard("theme-scope-dark", "Shape 4 · Per-question & Form Notes + Error", buildInteractionCardHtml("note", false))}
            ${renderGalleryCard("theme-scope-light", "Shape 5 · Tabbed Review Step", buildInteractionCardHtml("review", false))}
          </div>
        </section>

        <section class="gallery-section">
          <div class="gallery-section-head">
            <h2>5. Destructive Confirm Sheet (/quit)</h2>
            <span class="muted">Modal on Desktop · Bottom Sheet on 375 px Mobile</span>
          </div>
          <div class="gallery-grid-2">
            ${renderGalleryCard("theme-scope-light", "Confirm Sheet", confirmCardHtml)}
            ${renderGalleryCard("theme-scope-dark", "Confirm Sheet (Mobile Bottom Sheet)", confirmCardHtml, true)}
          </div>
        </section>
      </div>
    `;
  }

  function renderDecisions() {
    const el = document.getElementById("view-decisions");
    el.innerHTML = `
      <div class="decisions-wrap">
        <section class="decision-panel">
          <h1>Component Library Decision &amp; Design Tokens (Issue #12)</h1>
          <p><strong>Chosen library:</strong> Radix UI Primitives (<code>radix-ui</code>) + Tailwind CSS v4 with semantic <code>light-dark()</code> CSS design tokens (following the <code>shadcn/ui</code> ownership model).</p>
          <p style="color: var(--text-secondary);">
            <strong>Rationale:</strong> PiSwitch's web client is a dense, keyboard-first developer workbench embedded inside a single compiled Bun binary, requiring accessible focus-trapped dialogs for eleven built-in commands and destructive confirmations (<code>/quit</code>, <code>/new</code>), nested tree navigation (machine → cwd → instance), keyboard-driven <code>/</code> and <code>@</code> composer popups, and mobile bottom-sheet ergonomics at 375 px without looking like a generic consumer dashboard. Using Radix UI Primitives gives us battle-tested WAI-ARIA behavior—focus containment, Escape/light-dismiss, combobox/menu navigation, tabs, radio/checkbox groups, and collapsible blocks—while Tailwind CSS v4 paired with semantic <code>light-dark()</code> design tokens keeps visual styling 100% under our control in a minimal bundle that tree-shakes cleanly for single-binary embedding. Heavier opinionated suites (MUI, Ant Design, Mantine) carry runtime style overhead and default aesthetics that fight a compact, terminal-adjacent transcript UI, whereas fully hand-rolling dialogs, popovers, and roving-tabindex tabs would introduce avoidable accessibility bugs across mobile and desktop browsers.
          </p>
        </section>

        <section class="decision-panel">
          <h2>Semantic Color Tokens (Adapts to Light &amp; Dark)</h2>
          <div class="swatch-grid">
            <div class="swatch"><span class="swatch-chip" style="background: var(--bg-canvas)"></span><div><strong>--bg-canvas</strong><div class="muted">App canvas</div></div></div>
            <div class="swatch"><span class="swatch-chip" style="background: var(--bg-surface)"></span><div><strong>--bg-surface</strong><div class="muted">Cards &amp; rails</div></div></div>
            <div class="swatch"><span class="swatch-chip" style="background: var(--accent)"></span><div><strong>--accent</strong><div class="muted">Focus, web origin</div></div></div>
            <div class="swatch"><span class="swatch-chip" style="background: var(--live)"></span><div><strong>--live</strong><div class="muted">Live + solid dot</div></div></div>
            <div class="swatch"><span class="swatch-chip" style="background: var(--stale)"></span><div><strong>--stale</strong><div class="muted">Stale + hollow ring</div></div></div>
            <div class="swatch"><span class="swatch-chip" style="background: var(--danger)"></span><div><strong>--danger</strong><div class="muted">Gone, errors, /quit</div></div></div>
          </div>
        </section>
      </div>
    `;
  }

  function wireEvents() {
    document.addEventListener("click", (e) => {
      const target = e.target.closest("button, [data-pick-slash], [data-pick-at]");
      if (!target) return;

      if (target.dataset.viewBtn) {
        setView(target.dataset.viewBtn);
        return;
      }
      if (target.dataset.viewportBtn) {
        setViewport(target.dataset.viewportBtn);
        return;
      }
      if (target.dataset.themeBtn) {
        setTheme(target.dataset.themeBtn);
        return;
      }
      if (target.dataset.instanceSelect) {
        state.selectedInstanceId = target.dataset.instanceSelect;
        state.mobileTreeOpen = false;
        renderWorkspace();
        return;
      }
      if (target.dataset.treeInst) {
        state.selectedInstanceId = target.dataset.treeInst;
        state.mobileTreeOpen = false;
        renderWorkspace();
        return;
      }
      if (target.dataset.popupBtn) {
        const next = target.dataset.popupBtn;
        state.popup = state.popup === next ? "none" : next;
        state.popupIndex = 0;
        if (state.popup === "slash") state.composerText = "/";
        if (state.popup === "at") state.composerText = "Inspect @hub";
        if (state.popup === "none") state.composerText = "";
        renderComposer();
        syncToolbarPressed();
        return;
      }
      if (target.dataset.shapeBtn) {
        state.cardShape = target.dataset.shapeBtn;
        renderInteractionDock();
        syncToolbarPressed();
        return;
      }
      if (target.dataset.reviewTab !== undefined) {
        state.reviewTab = Number(target.dataset.reviewTab);
        renderInteractionDock();
        return;
      }
      if (target.id === "open-mobile-tree") {
        state.mobileTreeOpen = true;
        renderTree();
        return;
      }
      if (target.id === "close-mobile-tree") {
        state.mobileTreeOpen = false;
        renderTree();
        return;
      }
      if (target.id === "open-confirm-btn" || target.id === "header-quit-btn") {
        openConfirmDialog();
        return;
      }
      if (target.id === "history-pager-btn") {
        state.historyExpanded = !state.historyExpanded;
        renderTranscript();
        return;
      }
      if (target.id === "load-full-tool-btn") {
        state.toolFullLoaded = !state.toolFullLoaded;
        renderTranscript();
        return;
      }
      if (target.id === "jump-live-btn") {
        state.selectedInstanceId = "inst-live-1";
        renderWorkspace();
        return;
      }
      if (target.dataset.pickSlash) {
        const cmd = target.dataset.pickSlash;
        state.popup = "none";
        if (cmd === "/quit") {
          state.composerText = "";
          renderComposer();
          syncToolbarPressed();
          openConfirmDialog();
          return;
        }
        state.composerText = cmd + " ";
        renderComposer();
        syncToolbarPressed();
        document.getElementById("composer-input")?.focus();
        return;
      }
      if (target.dataset.pickAt) {
        state.popup = "none";
        state.composerText = `Check ${target.dataset.pickAt} `;
        renderComposer();
        syncToolbarPressed();
        document.getElementById("composer-input")?.focus();
        return;
      }
      if (target.hasAttribute("data-ic-cancel") || target.hasAttribute("data-ic-submit")) {
        if (state.cardShape === "preview") state.cardShape = "review";
        else if (state.cardShape === "review") state.cardShape = "none";
        else state.cardShape = "none";
        renderInteractionDock();
        syncToolbarPressed();
      }
    });

    document.getElementById("tree-rail").addEventListener("click", (e) => {
      if (e.target.id === "tree-rail" && state.mobileTreeOpen) {
        state.mobileTreeOpen = false;
        renderTree();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.mobileTreeOpen) {
        state.mobileTreeOpen = false;
        renderTree();
      }
    });

    window.addEventListener("storage", (e) => {
      if (e.key !== "piswitch-proto-theme") return;
      const next = e.newValue === "light" || e.newValue === "dark" ? e.newValue : "light dark";
      setTheme(next);
    });

    document.getElementById("composer-wrap").addEventListener("input", (e) => {
      if (e.target.id !== "composer-input") return;
      state.composerText = e.target.value;
      if (state.composerText.startsWith("/")) {
        state.popup = "slash";
      } else if (/(^|\s)@\S*$/.test(state.composerText)) {
        state.popup = "at";
      } else {
        state.popup = "none";
      }
      syncToolbarPressed();
      const inner = document.querySelector(".composer-inner");
      const existing = inner.querySelector(".completion-popup");
      if (existing) existing.remove();
      if (state.popup !== "none") {
        inner.insertAdjacentHTML("afterbegin", buildPopupHtml(state.popup, false));
      }
    });

    document.getElementById("composer-wrap").addEventListener("keydown", (e) => {
      if (e.target.id !== "composer-input" || state.popup === "none") return;
      const items = state.popup === "slash" ? SLASH_ITEMS : AT_ITEMS;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        state.popupIndex = (state.popupIndex + 1) % items.length;
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        state.popupIndex = (state.popupIndex - 1 + items.length) % items.length;
      } else if (e.key === "Escape") {
        e.preventDefault();
        state.popup = "none";
      } else if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        const picked = items[state.popupIndex % items.length];
        state.popup = "none";
        if (picked.name === "/quit") {
          state.composerText = "";
          renderComposer();
          syncToolbarPressed();
          openConfirmDialog();
          return;
        }
        state.composerText = picked.name ? `${picked.name} ` : `Check @${picked.path} `;
        renderComposer();
        syncToolbarPressed();
        document.getElementById("composer-input")?.focus();
        return;
      } else {
        return;
      }
      syncToolbarPressed();
      const inner = document.querySelector(".composer-inner");
      inner.querySelector(".completion-popup")?.remove();
      if (state.popup !== "none") {
        inner.insertAdjacentHTML("afterbegin", buildPopupHtml(state.popup, false));
      }
    });

    const dialog = document.getElementById("confirm-dialog");
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (ev) => {
        const r = dialog.getBoundingClientRect();
        return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
      };
      dialog.addEventListener("pointerdown", (ev) => { pressedOutside = isOutside(ev); });
      dialog.addEventListener("pointerup", (ev) => { if (pressedOutside && isOutside(ev)) dialog.close(); });
    }
    dialog.addEventListener("close", () => {
      const choice = dialog.returnValue;
      dialog.returnValue = "";
      if (choice === "quit") {
        state.selectedInstanceId = "inst-gone-1";
        renderWorkspace();
      }
    });
  }

  function applyUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const theme = params.get("theme");
    if (theme === "light" || theme === "dark" || theme === "light dark") {
      setTheme(theme);
    }
    const viewport = params.get("viewport");
    if (viewport === "desktop" || viewport === "mobile") {
      setViewport(viewport);
    }
    const inst = params.get("instance");
    if (inst) state.selectedInstanceId = inst;
    const shape = params.get("shape");
    if (shape) state.cardShape = shape;
    const popup = params.get("popup");
    if (popup === "slash" || popup === "at") {
      state.popup = popup;
      state.composerText = popup === "slash" ? "/" : "Inspect @hub";
    }
    if (params.get("drawer") === "1") state.mobileTreeOpen = true;
    renderWorkspace();
    const view = params.get("view");
    if (view === "gallery" || view === "decisions" || view === "workspace") {
      setView(view);
    }
    if (params.get("confirm") === "1") {
      openConfirmDialog();
    }
  }

  wireEvents();
  applyUrlParams();
})();
