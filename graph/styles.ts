import { css } from 'lit';

export const graphStyles = css`
  :host {
    display: block;
    min-height: 100vh;
    color-scheme: light dark;
    background: var(--bw-bg);
    --map-paper: var(--bw-sunk);
    --map-grid: color-mix(in srgb, var(--bw-muted) 18%, transparent);
    --map-edge: color-mix(in srgb, var(--bw-working) 66%, var(--bw-line));
    --map-fanout: var(--bw-waiting);
  }

  * { box-sizing: border-box; }
  a { color: inherit; text-decoration: none; }
  button { font: inherit; color: inherit; cursor: pointer; }
  :is(a, button):focus-visible {
    outline: 2px solid var(--bw-focus);
    outline-offset: 3px;
  }

  .masthead {
    background: var(--bw-surface);
    border-bottom: 1px solid var(--bw-line);
  }

  .masthead-inner {
    display: flex;
    align-items: center;
    gap: 32px;
    min-height: 61px;
    max-width: 1536px;
    margin: 0 auto;
    padding-inline: 44px;
  }

  .brand {
    font-size: 18px;
    font-weight: var(--bw-heavy);
    letter-spacing: -0.04em;
  }

  nav {
    align-self: stretch;
    display: flex;
    align-items: stretch;
    gap: 22px;
    font-size: 13px;
    font-weight: var(--bw-semibold);
    color: var(--bw-muted);
  }

  nav a {
    position: relative;
    display: inline-flex;
    align-items: center;
  }

  nav a[aria-current] { color: var(--bw-ink); }
  nav a[aria-current]::after {
    content: '';
    position: absolute;
    inset: auto 0 -1px;
    height: 2px;
    background: var(--bw-working);
  }

  main {
    max-width: 1536px;
    margin: 0 auto;
    padding: 36px 44px 44px;
  }

  .intro {
    display: flex;
    align-items: end;
    justify-content: space-between;
    gap: 18px;
    margin-bottom: 24px;
  }

  h1, h2, h3, p, dl, dd, ol, ul { margin: 0; }
  h1 {
    font-size: clamp(34px, 4vw, 54px);
    line-height: 1.04;
    font-weight: var(--bw-heavy);
    letter-spacing: -0.047em;
  }

  .intro p {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 11px;
    color: var(--bw-muted);
    font-size: 13px;
  }

  .status-counts {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    overflow: hidden;
    border: 1px solid var(--bw-line);
    border-radius: 9px;
    background: var(--bw-surface);
  }

  .status-counts > div {
    padding: 8px 16px 9px;
    min-width: 92px;
  }

  .status-counts > div + div { border-left: 1px solid var(--bw-line); }
  .status-counts dt { font-size: 11px; font-weight: var(--bw-semibold); color: var(--bw-muted); white-space: nowrap; }
  .status-counts dd { display: flex; align-items: center; gap: 9px; font: 650 22px/1.3 var(--bw-mono); }
  .state-mark { width: 8px; height: 8px; flex: none; background: var(--node-color); border-radius: 50%; }
  .needs-you .state-mark { transform: rotate(45deg); border-radius: 1px; }
  .done .state-mark { border-radius: 2px; }
  .idle .state-mark { background: transparent; border: 1.5px solid var(--node-color); }

  .workspace {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(280px, 320px);
    align-items: start;
    gap: 18px;
  }

  .surface {
    min-width: 0;
    border: 1px solid var(--bw-line);
    border-radius: 12px;
    background: var(--bw-surface);
  }

  .map-panel { overflow: hidden; }
  .map-header, .map-footer {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 12px 17px;
  }

  .map-header { justify-content: space-between; }
  h2 { font-size: var(--bw-text-l); font-weight: var(--bw-bold); letter-spacing: -0.025em; }
  .motion {
    min-height: 32px;
    padding: 0 9px;
    border: 1px solid var(--bw-line);
    border-radius: 5px;
    background: var(--bw-surface);
    color: var(--bw-muted);
    font-size: 11px;
    font-weight: var(--bw-bold);
    white-space: nowrap;
  }
  .motion:hover { color: var(--bw-ink); background: var(--bw-bg); }
  .motion span { margin-right: 3px; }

  .map-field {
    border-block: 1px solid var(--bw-line);
    background:
      radial-gradient(circle, var(--map-grid) 0.75px, transparent 1px) center / 19px 19px,
      radial-gradient(ellipse at 50% 40%, var(--bw-surface), var(--map-paper) 84%);
  }

  .map { display: block; width: 100%; }
  .map-phone { display: none; }

  .session-gradient stop { stop-color: var(--bw-working); }
  .session-gradient.shade-2 stop { stop-color: var(--bw-done); }
  .session-gradient.shade-3 stop { stop-color: var(--bw-needs-you); }
  .session-gradient.shade-4 stop { stop-color: var(--bw-waiting); }
  .working-gradient stop { stop-color: var(--bw-working); }
  .needs-you-gradient stop { stop-color: var(--bw-lit-needs-you); }
  .failed-gradient stop { stop-color: var(--bw-lit-failed); }

  .session-label {
    fill: var(--bw-muted);
    stroke: var(--map-paper);
    stroke-width: 4;
    stroke-linejoin: round;
    paint-order: stroke;
    font: var(--bw-bold) 12px var(--bw-mono);
    letter-spacing: 0.065em;
    text-transform: uppercase;
  }

  .edge { --edge-color: var(--bw-working); --track-color: var(--map-edge); }
  .edge.fanout { --edge-color: var(--map-fanout); --track-color: var(--map-fanout); }
  .edge.related { --track-color: var(--edge-color); }
  .track, .wake {
    fill: none;
    stroke-linecap: round;
    vector-effect: non-scaling-stroke;
  }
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

  .node, .idle { --node-color: var(--bw-quiet); }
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

  .paused .pulse, .paused .wake { display: none; }
  .paused .glow { animation-play-state: paused; }
  @media (prefers-reduced-motion: reduce) {
    .pulse, .wake, .motion { display: none; }
    :is(.working, .background) .glow { animation: none; }
  }

  .map-footer { min-height: 48px; color: var(--bw-muted); font-size: 11px; }
  .map-footer > span { display: inline-flex; align-items: center; gap: 7px; white-space: nowrap; }
  .line-key { width: 16px; border-top: 2px solid var(--map-edge); }
  .fanout-key { border-color: var(--map-fanout); border-top-style: dashed; }
  .older-key { border-color: var(--bw-muted); opacity: 0.45; }
  .map-hint { margin-left: auto; }

  aside { display: grid; gap: 14px; }
  .panel { padding: 17px; }
  .eyebrow {
    margin-bottom: 7px;
    color: var(--bw-muted);
    font: 630 10px/1.5 var(--bw-mono);
    letter-spacing: 0.075em;
    text-transform: uppercase;
  }
  .agent-heading { display: flex; justify-content: space-between; align-items: center; gap: 8px; --badge: 1.5rem; }
  .agent-heading h2 { flex: 1; font-size: 22px; line-height: 1.12; }
  .agent-session { margin-top: 6px; color: var(--bw-muted); font-size: 12px; }
  .attention-note {
    margin-top: 14px;
    padding: 8px 10px;
    border-left: 2px solid var(--chip);
    border-radius: 0 4px 4px 0;
    background: var(--map-paper);
    color: var(--bw-ink);
    font-size: 12px;
    line-height: 1.5;
  }
  .agent-link { display: inline-block; margin-top: 12px; color: var(--bw-focus); text-decoration: underline; font-size: var(--bw-text-s); }
  .graph-warning {
    margin: 0 0 12px;
    padding: 8px 14px;
    border-radius: var(--bw-radius-m);
    background: var(--bw-warn-bg);
    color: var(--bw-warn-ink);
    font-size: var(--bw-text-s);
    list-style: none;
  }
  .map-field { position: relative; }
  .empty-map {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: var(--bw-muted);
  }
  .connections { margin-top: 16px; border-top: 1px solid var(--bw-line); padding-top: 12px; }
  .connections h3 { display: flex; gap: 6px; align-items: center; font-size: 12px; }
  .connections h3 span { color: var(--bw-muted); font: 11px var(--bw-mono); }
  .connections ul, .activity { padding: 0; list-style: none; }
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

  .activity { margin-top: 11px; }
  .activity li + li { border-top: 1px solid var(--bw-line); }
  .activity button, .activity .event {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 3px 9px;
    padding: 9px 0;
    line-height: 1.36;
    font-size: 12px;
  }
  .activity li:last-child button { padding-bottom: 2px; }
  .activity time {
    flex: none;
    color: var(--bw-muted);
    font: 10px/1.64 var(--bw-mono);
  }
  .activity small { grid-column: 2; color: var(--bw-muted); font-size: 11px; }
  .activity .attention strong { color: var(--bw-needs-you); }

  @media (max-width: 1080px) {
    .masthead-inner { padding-inline: 26px; }
    main { padding-inline: 26px; }
    .workspace { grid-template-columns: minmax(0, 1fr) 265px; gap: 12px; }
    .panel { padding: 13px; }
  }

  @media (max-width: 900px) {
    .workspace { grid-template-columns: minmax(0, 1fr); }
    aside { grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
  }

  @media (max-width: 650px) {
    .masthead-inner { min-height: 52px; padding-inline: 16px; gap: 26px; }
    nav { gap: 17px; }
    main { padding: 21px 12px 28px; }
    .intro { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; margin-bottom: 14px; }
    .intro > div:first-child { padding-inline: 3px; }
    .intro p { margin-top: 7px; }
    .status-counts > div { min-width: 0; padding: 6px 10px; }
    .status-counts dd { font-size: 18px; }
    .map-header, .map-footer { padding: 8px 11px; }
    .map-footer { min-height: 36px; }
    .map-footer .map-hint { display: none; }
    .map-desktop { display: none; }
    .map-phone { display: block; max-width: 440px; margin-inline: auto; }
    .map-phone .session-label { font-size: 10px; }
    .map-phone .node-label { font-size: 15px; }
    aside { grid-template-columns: minmax(0, 1fr); gap: 12px; }
    .panel { padding: 13px; }
    .connections button, .activity button { min-height: 36px; }
  }
`;
