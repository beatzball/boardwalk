import { css } from 'lit';

export const graphStyles = css`
  :host {
    display: flex;
    flex-direction: column;
    height: 100vh;
    height: 100dvh;
    color-scheme: light dark;
    background: var(--bw-bg);
    --map-paper: var(--bw-sunk);
    --map-grid: color-mix(in srgb, var(--bw-muted) 21%, transparent);
    --map-edge: color-mix(in srgb, var(--bw-working) 66%, var(--bw-line));
    --map-fanout: var(--bw-waiting);
    --control-inset: 20px;
  }

  * { box-sizing: border-box; }
  [hidden], .filtered { display: none !important; }
  h1, h2, h3, p, dl, dd, ol, ul, figure { margin: 0; }
  ol, ul { padding: 0; list-style: none; }
  a { color: inherit; text-decoration: none; }
  button, input { font: inherit; color: inherit; }
  button, summary { cursor: pointer; }
  :is(a, button, summary, .overview-map):focus-visible {
    outline: 2px solid var(--bw-focus);
    outline-offset: 2px;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    clip-path: inset(50%);
    overflow: hidden;
    white-space: nowrap;
  }

  .masthead {
    flex: none;
    display: flex;
    align-items: center;
    gap: 15px;
    padding: 0 24px;
    height: 61px;
    background: var(--bw-surface);
    border-bottom: 1px solid var(--bw-line);
  }
  .brand {
    font-size: 22px;
    font-weight: var(--bw-heavy);
    letter-spacing: -.065em;
  }
  h1 {
    padding-left: 15px;
    border-left: 1px solid var(--bw-line);
    font-size: 13px;
    line-height: 1.4;
    font-weight: var(--bw-bold);
  }
  .motion {
    margin-left: auto;
    min-height: 34px;
    padding: 0 9px;
    border: 1px solid var(--bw-line);
    border-radius: 6px;
    background: var(--bw-surface);
    color: var(--bw-muted);
    font-size: 11px;
    font-weight: var(--bw-bold);
  }
  .motion:hover { color: var(--bw-ink); background: var(--bw-prompt-bg); }

  main {
    flex: 1;
    min-height: 0;
    position: relative;
    overflow: hidden;
    isolation: isolate;
    --sheet-height: 0px;
  }

  .surface {
    min-width: 0;
    border: 1px solid var(--bw-line);
    border-radius: 10px;
    background: var(--bw-surface);
    box-shadow: var(--bw-raise);
  }

  .map {
    display: block;
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    touch-action: none;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
    cursor: grab;
    background:
      radial-gradient(circle, var(--map-grid) .85px, transparent 1.1px) 0 0 / 20px 20px,
      radial-gradient(ellipse at 50% 44%, var(--bw-surface), var(--map-paper) 88%);
  }
  .map.dragging { cursor: grabbing; }
  .empty-map { position: absolute; inset: 45% 0 auto; text-align: center; color: var(--bw-muted); pointer-events: none; }

  .shade-0, .shade-1 { --group-color: var(--bw-working); }
  .shade-2 { --group-color: var(--bw-done); }
  .shade-3 { --group-color: var(--bw-needs-you); }
  .shade-4 { --group-color: var(--bw-waiting); }
  .halo {
    fill: var(--group-color);
    fill-opacity: .05;
    stroke: var(--group-color);
    stroke-opacity: .27;
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }
  .session { cursor: pointer; outline: none; }
  .session-label { pointer-events: none; }
  .session-tag { pointer-events: all; }
  .session:is([aria-pressed=true], :hover, :focus-visible) .halo { fill-opacity: .09; stroke-opacity: .8; }
  .session:is([aria-pressed=true], :focus-visible) .session-tag { stroke: var(--group-color); }
  .world [data-dimmed] { opacity: .3; }
  .session-tag { fill: var(--bw-surface); stroke: var(--bw-line); stroke-width: 1; }
  .session-mark { fill: var(--group-color); }
  .session-name {
    fill: var(--bw-ink);
    font: var(--bw-heavy) 12px var(--bw-mono);
    letter-spacing: .035em;
    text-transform: uppercase;
  }
  .session-total { fill: var(--bw-muted); font: var(--bw-semibold) 10px var(--bw-mono); }
  .compact-summary { display: none; }
  .compact-halo { transform: scale(var(--summary-halo-x, 1), var(--summary-halo-y, 1)); }
  .compact-content { transform: scale(var(--summary-content-scale, 1)); pointer-events: none; }
  .compact-name { fill: var(--bw-ink); font: var(--bw-heavy) 12px var(--bw-font); }
  .compact-count { fill: var(--node-color); font: var(--bw-bold) 10px var(--bw-mono); }
  .compact-count:not(.working) .compact-dot { fill: none; stroke: var(--node-color); }
  .map[data-detail=compact] :is(.session-halo, .session-label, .edge, .node) { display: none; }
  .map[data-detail=compact] .compact-summary { display: block; }
  .map [data-offscreen]:is(.session-label, .compact-summary) { visibility: hidden; }
  .working-gradient stop { stop-color: var(--bw-working); }
  .needs-you-gradient stop { stop-color: var(--bw-lit-needs-you); }
  .failed-gradient stop { stop-color: var(--bw-lit-failed); }

  .edge { --edge-color: var(--bw-working); --track-color: var(--map-edge); }
  .edge.fanout { --edge-color: var(--map-fanout); --track-color: var(--map-fanout); }
  .edge.related { --track-color: var(--edge-color); }
  .track, .wake {
    fill: none;
    stroke-linecap: round;
    vector-effect: non-scaling-stroke;
  }
  .edge { pointer-events: none; }
  .track { stroke: var(--track-color); stroke-width: 1.5; opacity: calc(.12 + .52 * var(--freshness)); }
  .fanout .track { stroke-dasharray: 3 5; }
  .related .track { opacity: calc(.15 + .69 * var(--freshness)); }
  .wake {
    stroke: var(--edge-color);
    stroke-width: 2.6;
    opacity: 0;
  }
  .pulse { opacity: 0; }
  .pulse-aura { fill: var(--edge-color); opacity: .37; }
  .pulse-head {
    fill: #fff;
    stroke: var(--edge-color);
    stroke-width: 2;
  }

  :is(.node, .mini-node, .idle, .unknown, .outside, .interrupted) { --node-color: var(--bw-quiet); }
  .working, .background { --node-color: var(--bw-working); --node-on: var(--bw-working-on); }
  .needs-you { --node-color: var(--bw-needs-you); --node-lit: var(--bw-lit-needs-you); --node-on: var(--bw-lit-needs-you-ink); }
  .failed { --node-color: var(--bw-failed); --node-lit: var(--bw-lit-failed); --node-on: var(--bw-lit-failed-ink); }
  .done { --node-color: var(--bw-done); }
  .waiting { --node-color: var(--bw-waiting); }

  .node { cursor: pointer; outline: none; }
  .node * { pointer-events: none; }
  .node .target { fill: transparent; pointer-events: all; }
  /* The harness badge takes the pointer too (#89, PR #100 review): its
     tooltip shows on hover, and a click on it selects its node. On a node
     that needs you, the badge sits outside the target circle. */
  .node .badge-mark rect { pointer-events: all; }
  .dot { fill: var(--node-color); }
  .core { fill: var(--node-on); }
  :is(.working, .background) .dot { stroke: var(--node-on); stroke-width: 1.5; }
  :is(.needs-you, .failed) .dot { fill: var(--node-lit); stroke: var(--node-color); stroke-width: 2.5; }
  .done .dot { opacity: .68; }
  :is(.idle, .unknown, .outside, .interrupted) .dot { fill: var(--map-paper); stroke: var(--node-color); stroke-width: 1.6; opacity: .7; }
  .attention-ring { fill: none; stroke: var(--node-color); opacity: .52; stroke-width: 1.3; }
  :is(.working, .background) .glow { animation: breathe 3.8s ease-in-out infinite alternate; }
  @keyframes breathe {
    from { opacity: .65; }
    to { opacity: 1; }
  }

  .selection { fill: none; stroke: var(--node-color); stroke-width: 1.4; opacity: 0; }
  .node:is(:hover, [aria-pressed="true"]) .selection { opacity: 1; }
  .node:focus-visible .selection { opacity: 1; stroke: var(--bw-focus); stroke-width: 3; }
  .node-label {
    fill: var(--bw-ink);
    stroke: var(--map-paper);
    stroke-width: 4;
    stroke-linejoin: round;
    paint-order: stroke;
    font-size: 12px;
    font-weight: var(--bw-bold);
    user-select: none;
  }
  .node-label.secondary, .node-badge.secondary { display: none; }
  .node:is(:hover, :focus-visible) :is(.node-label, .node-badge).secondary { display: block; }
  :is(.needs-you, .failed) .node-label { fill: var(--node-color); }
  .node-state {
    display: none;
    fill: var(--bw-muted);
    stroke: var(--map-paper);
    stroke-width: 2;
    paint-order: stroke;
    font: var(--bw-semibold) 7px var(--bw-mono);
    transform: translateY(-10px);
  }
  .map[data-detail=close] :is(.node-label, .node-state) { display: block; }
  .map[data-detail=close] .node-label { font-size: 9px; stroke-width: 2; transform: translateY(-6px); }
  /* Keep the transparent keyboard target when skipping paint for an offscreen node. */
  .node[data-offscreen] > :not(.target),
  .node[data-label-offscreen] > :is(.node-label, .node-state) { visibility: hidden; }

  .paused .pulse, .paused .wake { display: none; }
  .paused .glow { animation-play-state: paused; }
  @media (prefers-reduced-motion: reduce) {
    .pulse, .wake, .motion { display: none; }
    :is(.working, .background) .glow { animation: none; }
  }

  .top-controls, .status-counts, .warnings, .selection-panel, .map-footer, .map-tools { position: absolute; }
  .top-controls {
    top: 18px;
    left: var(--control-inset);
    max-width: calc(100% - 420px);
    z-index: 3;
    display: grid;
    justify-items: start;
    gap: 8px;
    pointer-events: none;
  }
  .top-controls > * { pointer-events: auto; }

  .search-box { position: relative; width: min(282px, 100%); }
  .search { display: flex; align-items: center; gap: 9px; min-height: 40px; padding: 0 11px; }
  .search:focus-within { outline: 2px solid var(--bw-focus); }
  .search svg, .icon-button svg {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.4;
    stroke-linecap: round;
    stroke-linejoin: round;
    color: var(--bw-muted);
    flex: none;
  }
  .search input {
    min-width: 0;
    width: 100%;
    min-height: 37px;
    background: transparent;
    border: 0;
    outline: none;
    color: var(--bw-ink);
    font-size: 13px;
    font-weight: var(--bw-semibold);
  }
  .search input::placeholder { color: var(--bw-muted); opacity: 1; }
  .search kbd {
    padding: 1px 5px;
    border: 1px solid var(--bw-line);
    border-radius: 4px;
    background: var(--map-paper);
    color: var(--bw-muted);
    font: 11px var(--bw-mono);
  }
  .search-results {
    position: absolute;
    inset: calc(100% + 5px) 0 auto;
    z-index: 2;
    max-height: min(48vh, 320px);
    overflow: auto;
    padding: 4px;
  }
  .search-results button {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 7px 8px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    text-align: left;
    font-size: 12px;
  }
  .search-results :is(span, .no-results) { color: var(--bw-muted); }
  .no-results { padding: 6px 8px; font-size: 12px; }

  .icon-button {
    display: grid;
    place-items: center;
    width: 32px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--bw-muted);
    flex: none;
    font: 16px/1 var(--bw-mono);
  }
  .icon-button:disabled { opacity: .4; cursor: default; }
  .icon-button:hover:not(:disabled), .search-results button:hover,
  .group-chip:hover, .group-chip[aria-pressed=true] { background: var(--bw-prompt-bg); }
  .group-chips { display: flex; align-items: center; max-width: 100%; padding: 3px; }
  .chip-scroll { display: flex; gap: 2px; padding: 1px; min-width: 0; overflow: auto; scrollbar-width: thin; }
  .group-chip {
    background: transparent;
    flex: none;
    color: var(--bw-muted);
    border: 1px solid transparent;
    border-radius: 6px;
    padding: 5px 7px;
    font-size: 12px;
    text-align: left;
  }
  .group-chip[aria-pressed=true] { border-color: color-mix(in srgb, var(--bw-focus) 29%, var(--bw-line)); color: var(--bw-ink); }
  .group-row { display: flex; align-items: center; gap: 6px; }
  .group-row strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .group-mark, .state-mark { width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .group-mark { background: var(--group-color); }
  .group-total { margin-left: auto; color: var(--bw-muted); font: 11px var(--bw-mono); }

  .group-card { display: none; width: 224px; }
  .vertical .group-card { display: block; }
  .vertical .group-chips { display: none; }
  .group-card header { display: flex; align-items: center; padding: 5px 7px 5px 12px; }
  .group-card header h2 { margin-right: auto; font-size: 13px; font-weight: var(--bw-heavy); }
  .group-card ul { padding: 5px; border-top: 1px solid var(--bw-line); max-height: min(58vh, 480px); overflow: auto; }
  .group-card .group-chip { width: 100%; color: var(--bw-ink); }
  .group-states { display: flex; flex-wrap: wrap; gap: 6px 10px; margin-top: 5px; color: var(--bw-muted); font: 10px var(--bw-mono); }
  .group-states > span { display: inline-flex; align-items: center; gap: 5px; }

  .status-counts {
    top: 18px;
    right: var(--control-inset);
    display: flex;
    max-width: min(51%, 650px);
    min-height: 40px;
    overflow: auto;
    scrollbar-width: thin;
    white-space: nowrap;
  }
  .status-counts > div { display: flex; align-items: center; gap: 5px; padding: 0 9px; }
  .status-counts > div + div { border-left: 1px solid var(--bw-line); }
  .status-counts dt { color: var(--bw-muted); font-size: 11px; font-weight: var(--bw-semibold); }
  .status-counts dd { display: flex; align-items: center; gap: 6px; font: var(--bw-bold) 12px var(--bw-mono); }
  .state-mark { display: inline-block; background: var(--node-color); }
  :is(.needs-you, .failed) .state-mark { transform: rotate(45deg); border-radius: 1px; }
  .done .state-mark { border-radius: 2px; }
  :is(.idle, .unknown, .outside, .interrupted) .state-mark { background: transparent; border: 1px solid var(--node-color); }
  .warnings {
    top: 69px;
    right: var(--control-inset);
    z-index: 2;
    display: grid;
    justify-items: end;
    gap: 4px;
    max-width: min(390px, 48%);
    max-height: 112px;
    overflow: auto;
  }
  .graph-warning {
    padding: 6px 9px;
    border-radius: var(--bw-radius-m);
    background: var(--bw-warn-bg);
    color: var(--bw-warn-ink);
    font-size: 11px;
  }

  .selection-panel {
    z-index: 4;
    top: 73px;
    right: var(--control-inset);
    width: min(326px, 38%);
    max-height: calc(100% - 270px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .inspector-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 8px 6px 16px;
    border-bottom: 1px solid var(--bw-line);
  }
  .eyebrow, .overview figcaption {
    color: var(--bw-muted);
    font: var(--bw-bold) 10px var(--bw-mono);
    letter-spacing: .075em;
    text-transform: uppercase;
  }
  .inspector-body { padding: 14px 16px 17px; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .agent-heading { display: flex; align-items: center; gap: 8px; --badge: 1.5rem; }
  .agent-heading h2 {
    flex: 1;
    font-size: 22px;
    line-height: 1.12;
    letter-spacing: -.035em;
    font-weight: var(--bw-heavy);
    overflow-wrap: anywhere;
  }
  .agent-session { margin-top: 6px; color: var(--bw-muted); font-size: 12px; }
  .attention-note {
    margin-top: 14px;
    padding: 8px 10px;
    border-left: 2px solid var(--chip);
    border-radius: 0 4px 4px 0;
    background: color-mix(in srgb, var(--chip) 16%, var(--bw-surface));
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .agent-link { display: inline-block; margin-top: 13px; color: var(--bw-focus); font-size: 12px; font-weight: var(--bw-bold); }
  .agent-link:hover { text-decoration: underline; }
  .connections { margin-top: 14px; }
  .connections h3 { display: flex; gap: 6px; align-items: center; font-size: 12px; }
  .connections h3 span { color: var(--bw-muted); font: 11px var(--bw-mono); }
  .connections p { margin-top: 5px; color: var(--bw-muted); font-size: 12px; }
  .connections button, .activity button {
    width: 100%;
    background: transparent;
    border: 0;
    border-radius: 5px;
    text-align: left;
  }
  .connections button {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 0 3px;
    font-size: 12px;
  }
  .connections .external-sender { display: flex; flex-wrap: wrap; gap: 6px; justify-content: space-between; }
  .connections button span { color: var(--bw-muted); }
  .connections button:hover strong, .activity button:hover strong { text-decoration: underline; }

  .group-inspector > h2 { margin-bottom: 12px; font-size: 20px; }
  .inspector-group + .inspector-group { border-top: 1px solid var(--bw-line); margin-top: 15px; padding-top: 15px; }
  .group-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 1px solid var(--bw-line);
    border-radius: 999px;
    padding: 4px 8px;
    color: var(--bw-muted);
    font: var(--bw-semibold) 11px var(--bw-mono);
  }
  .detail-counts {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 1px;
    background: var(--bw-line);
    border: 1px solid var(--bw-line);
    border-radius: 7px;
    overflow: hidden;
    margin-top: 12px;
  }
  .detail-counts > div { display: grid; justify-items: center; padding: 5px 3px; background: var(--bw-surface); }
  .detail-counts dt { color: var(--bw-muted); font-size: 10px; text-align: center; }
  .detail-counts dd { display: flex; align-items: center; gap: 5px; grid-row: 1; font: var(--bw-bold) 14px var(--bw-mono); }
  .group-agents { max-height: 184px; overflow: auto; scrollbar-width: thin; }
  .group-inspector li + li { border-top: 1px solid var(--bw-line); }
  .group-agents strong { display: inline-flex; align-items: center; gap: 6px; }

  .map-footer { z-index: 2; left: var(--control-inset); bottom: 18px; }
  .activity-drawer { width: max-content; max-width: min(310px, 42vw); }
  .activity-drawer summary {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 9px 12px;
    font-size: 12px;
    font-weight: var(--bw-heavy);
    list-style: none;
  }
  .activity-drawer summary::-webkit-details-marker { display: none; }
  .activity-drawer summary::after { content: '⌃'; margin-left: auto; color: var(--bw-muted); }
  .activity-drawer[open] summary::after { transform: rotate(180deg); }
  .activity-drawer summary span { color: var(--bw-muted); }
  .activity { max-height: min(35vh, 300px); overflow: auto; padding: 0 10px 7px; }
  .activity li + li { border-top: 1px solid var(--bw-line); }
  .activity button, .activity .event {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 3px 9px;
    padding: 8px 0;
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .activity time { color: var(--bw-muted); font: 10px/1.64 var(--bw-mono); }
  .activity small { grid-column: 2; color: var(--bw-muted); font-size: 11px; }
  .legend { display: flex; margin-top: 7px; gap: 11px; color: var(--bw-muted); font-size: 11px; }
  .legend > span { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
  .line-key { width: 15px; border-top: 1px solid var(--map-edge); }
  .fanout-key { border-color: var(--map-fanout); border-top-style: dashed; }
  .older-key { border-color: var(--bw-muted); opacity: .6; }

  .map-tools { display: grid; justify-items: end; gap: 8px; right: var(--control-inset); bottom: 18px; }
  .overview { width: 162px; padding: 8px 9px; }
  .overview figcaption { margin-bottom: 6px; }
  .overview-map {
    display: block;
    width: 100%;
    border-radius: 3px;
    background: var(--map-paper);
    touch-action: none;
    cursor: grab;
  }
  .overview-map:active { cursor: grabbing; }
  .overview-map .halo { stroke-width: .6; fill-opacity: .12; }
  .overview-world { pointer-events: none; }
  .mini-node { fill: var(--node-color); }
  .viewport { fill: var(--bw-focus); fill-opacity: .08; stroke: var(--bw-focus); stroke-opacity: .7; }
  .zoom-strip { display: flex; align-items: center; padding: 3px; }
  .zoom-strip .fit { border-left: 1px solid var(--bw-line); border-radius: 0 5px 5px 0; }
  .zoom-level { min-width: 49px; text-align: center; color: var(--bw-muted); font: var(--bw-bold) 11px var(--bw-mono); }

  @media (max-width: 930px) {
    .top-controls { max-width: calc(100% - 365px); }
  }

  @media (max-width: 700px) {
    :host { --control-inset: 12px; }
    .masthead { height: 52px; padding-inline: 12px; gap: 9px; }
    .brand { font-size: 20px; }
    h1 { padding-left: 9px; }
    .top-controls { inset: 12px var(--control-inset) auto; max-width: none; }
    .search-box { width: 100%; }
    .chip-scroll { scrollbar-width: none; }
    .group-chip { padding-inline: 5px; }
    .group-chips .group-total { display: none; }
    .group-chips .layout-toggle, .vertical .group-card { display: none; }
    .vertical .group-chips { display: flex; }
    .status-counts {
      top: 101px;
      left: var(--control-inset);
      right: auto;
      max-width: calc(100% - 24px);
      min-height: 31px;
    }
    .status-counts > div { padding: 0 6px; }
    .status-counts dt { font-size: 10px; }
    .status-counts dd { font-size: 11px; }
    .warnings { top: 138px; left: var(--control-inset); max-width: calc(100% - 24px); justify-items: start; }
    .selection-panel {
      inset: auto 0 0;
      width: auto;
      max-height: 43%;
      border-radius: 16px 16px 0 0;
      padding-bottom: env(safe-area-inset-bottom);
    }
    .inspector-header .icon-button { width: 42px; height: 38px; }
    .map-tools, .map-footer { bottom: calc(var(--sheet-height) + max(12px, env(safe-area-inset-bottom))); }
    .zoom-strip .icon-button { width: 38px; height: 40px; }
    .overview { width: 118px; padding: 5px; }
    .overview figcaption { margin-bottom: 3px; font-size: 8px; }
    main:has(.selection-panel) .overview { display: none; }
    .activity-drawer summary { padding: 13px 8px; }
    main:has(.selection-panel) .legend { display: none; }
    .legend { gap: 6px; font-size: 10px; }
    .line-key { width: 8px; }
  }

  @media (max-height: 480px) {
    .overview { display: none; }
    .selection-panel { max-height: calc(100% - 101px); }
  }
`;
