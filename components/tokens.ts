/**
 * The board's look, in one place (issue #61): colour, type, space, radius,
 * elevation and motion, as CSS custom properties on the page, for light and
 * dark. Custom properties pass into every shadow root below, so the board,
 * its columns, its cards and the card detail all read one set. Light and dark
 * follow the system setting.
 *
 * The idea, "Signal" (owner's pick, 2026-12-02): colour does the talking,
 * and it is loud in one place. A card in ATTENTION is lit: the whole card is
 * its state's colour, so it shows from across the room and on a small phone.
 * Every other card stays quiet, with its state in a solid pill. Column names
 * are big, over a thick bar in the column's colour.
 *
 * No fonts from the network: the board must work offline. Avenir Next ships
 * with macOS and iOS; anywhere else the system face takes its place.
 *
 * Contrast: every text colour below meets WCAG AA (4.5:1) on the background
 * it is drawn on, and every focus ring 3:1, in both themes. The pairs are
 * checked in test/tokens.test.ts: add a new pair there when you add one here.
 */
import { css, html, svg, type SVGTemplateResult, type TemplateResult } from 'lit';
import { harnessText } from '../board/display.js';

/**
 * The page's own background, outside every shadow root, in each theme. The
 * same two values as --bw-bg below; pages/ put them in the page's head, so a
 * page longer than the board is not white.
 */
export const PAGE_BG = { light: '#f3f4f7', dark: '#131822' } as const;

/**
 * The `<head>` lines every page carries, for the page outside its shadow
 * roots: no margin round the board, and the board's own background under it.
 * `color-scheme` lets the browser draw its own parts dark too.
 */
export const PAGE_HEAD =
  '<meta name="color-scheme" content="light dark" />' +
  `<style>html,body{margin:0;background:${PAGE_BG.light}}` +
  `@media (prefers-color-scheme:dark){html,body{background:${PAGE_BG.dark}}}</style>`;

export const tokens = css`
  :host {
    /* Type. One family; weight and size make the hierarchy. */
    --bw-font: 'Avenir Next', Avenir, system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', sans-serif;
    --bw-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
    --bw-text-xs: 0.75rem; /* labels, ages, pills */
    --bw-text-s: 0.875rem; /* a card's body */
    --bw-text-m: 0.9375rem; /* notices, the detail's messages */
    --bw-text-l: 1.0625rem; /* a card's name, the summary */
    --bw-text-xl: 1.375rem; /* a column's name */
    --bw-text-2xl: 1.625rem; /* the board's name, the detail's title */
    --bw-leading: 1.45;
    --bw-medium: 500;
    --bw-semibold: 600;
    --bw-bold: 700;
    --bw-heavy: 800;

    /* Space, on a 4 px step. */
    --bw-space-1: 0.25rem;
    --bw-space-2: 0.5rem;
    --bw-space-3: 0.75rem;
    --bw-space-4: 1rem;
    --bw-space-5: 1.25rem;
    --bw-space-6: 1.5rem;
    --bw-space-8: 2rem;

    /* Shape. */
    --bw-radius-s: 4px; /* code */
    --bw-radius-m: 8px; /* buttons, code blocks */
    --bw-radius-l: 12px; /* cards, notices, messages */
    --bw-radius-pill: 999px;
    --bw-edge: 2px; /* a card's outline */
    --bw-bar: 4px; /* the bar under a column's name */

    /* Elevation: only a lit card stands off the page. */
    --bw-raise: 0 1px 2px rgb(16 22 31 / 0.08), 0 10px 24px -14px rgb(16 22 31 / 0.45);

    /* Motion. Reduced motion sets every duration to zero, below. */
    --bw-ease: cubic-bezier(0.2, 0.8, 0.2, 1);
    --bw-quick: 0.2s;
    --bw-settle: 0.9s;

    /* The page. */
    --bw-bg: #f3f4f7;
    --bw-surface: #ffffff;
    --bw-sunk: #eceef3; /* code, the inside of a bar */
    --bw-ink: #10161f;
    --bw-muted: #525c6a;
    --bw-line: #dce1e8;
    --bw-focus: #1d5fc4;
    --bw-prompt-bg: #e8effb;

    /* Notices. */
    --bw-drop-bg: #ffd66b;
    --bw-drop-ink: #2a1b00;
    --bw-warn-bg: #fff1d4;
    --bw-warn-ink: #4d3300;

    /*
     * Each state: its colour (a pill, a bar, text on the page) and the ink
     * that sits on it. Needs you and failed also have a lit fill, for a card
     * in ATTENTION, with its own ink and quieter ink.
     */
    --bw-needs-you: #8a4a00;
    --bw-needs-you-on: #ffffff;
    --bw-failed: #b0202b;
    --bw-failed-on: #ffffff;
    --bw-working: #1d5fc4;
    --bw-working-on: #ffffff;
    --bw-waiting: #6a3dbf;
    --bw-waiting-on: #ffffff;
    --bw-done: #1b7140;
    --bw-done-on: #ffffff;
    --bw-quiet: #5b6574;
    --bw-quiet-on: #ffffff;

    --bw-lit-needs-you: #ffc861;
    --bw-lit-needs-you-ink: #2a1a00;
    --bw-lit-needs-you-muted: #5c3d00;
    --bw-lit-failed: #ffb3ac;
    --bw-lit-failed-ink: #3a0808;
    --bw-lit-failed-muted: #6e1f1f;

    /*
     * Each harness's badge (issue #89): a colour of its own and the ink on
     * it. The hues keep clear of the states' (amber, red, blue, violet,
     * green), so a badge never reads as a state.
     */
    --bw-harness-claude: #0b6b66;
    --bw-harness-claude-on: #ffffff;
    --bw-harness-codex: #2b3442;
    --bw-harness-codex-on: #ffffff;
    --bw-harness-copilot: #9c2a6b;
    --bw-harness-copilot-on: #ffffff;
    --bw-harness-opencode: #556311;
    --bw-harness-opencode-on: #ffffff;
    --bw-harness-pi: #6b4e37;
    --bw-harness-pi-on: #ffffff;

    color: var(--bw-ink);
    font-family: var(--bw-font);
    line-height: var(--bw-leading);
  }

  @media (prefers-color-scheme: dark) {
    :host {
      --bw-raise: 0 1px 2px rgb(0 0 0 / 0.4), 0 10px 28px -14px rgb(0 0 0 / 0.9);

      --bw-bg: #131822;
      --bw-surface: #1c2330;
      --bw-sunk: #161c27;
      --bw-ink: #eef1f5;
      --bw-muted: #a4aebb;
      --bw-line: #2c3544;
      --bw-focus: #82b3ff;
      --bw-prompt-bg: #1b2a44;

      --bw-drop-bg: #f2c14e;
      --bw-drop-ink: #241700;
      --bw-warn-bg: #33291a;
      --bw-warn-ink: #f6d99a;

      --bw-needs-you: #f2b54d;
      --bw-needs-you-on: #221400;
      --bw-failed: #f28b82;
      --bw-failed-on: #2a0505;
      --bw-working: #82b3ff;
      --bw-working-on: #0b1a33;
      --bw-waiting: #c4abff;
      --bw-waiting-on: #1c1137;
      --bw-done: #70d69b;
      --bw-done-on: #072618;
      --bw-quiet: #a4aebb;
      --bw-quiet-on: #131822;

      --bw-lit-needs-you: #f2b54d;
      --bw-lit-needs-you-ink: #221400;
      --bw-lit-needs-you-muted: #4d3200;
      --bw-lit-failed: #f28b82;
      --bw-lit-failed-ink: #2a0505;
      --bw-lit-failed-muted: #561414;

      --bw-harness-claude: #5cc9bf;
      --bw-harness-claude-on: #04211f;
      --bw-harness-codex: #d5dbe4;
      --bw-harness-codex-on: #131822;
      --bw-harness-copilot: #f2a0cf;
      --bw-harness-copilot-on: #2e0a1d;
      --bw-harness-opencode: #c2d46a;
      --bw-harness-opencode-on: #1d2300;
      --bw-harness-pi: #d8bca1;
      --bw-harness-pi-on: #2a1b10;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    :host {
      --bw-quick: 0s;
      --bw-settle: 0s;
    }
  }
`;

/** Text a screen reader reads and the eye does not see. */
export const visuallyHidden = css`
  .vh {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }
`;

/**
 * A state's colours for whatever carries `data-chip` (a card, the detail's
 * head): `--chip` and `--chip-on` for its pill, `--reason` for its reason
 * line. With `data-lit`, the element is lit: `--fill`, `--ink` and `--muted`
 * colour the whole of it, and the pill turns inside out.
 */
export const stateStyles = css`
  [data-chip] {
    --chip: var(--bw-quiet);
    --chip-on: var(--bw-quiet-on);
    --reason: var(--bw-muted);
    --fill: var(--bw-surface);
    --ink: var(--bw-ink);
    --muted: var(--bw-muted);
  }
  [data-chip='needs-you'] { --chip: var(--bw-needs-you); --chip-on: var(--bw-needs-you-on); --reason: var(--bw-needs-you); }
  [data-chip='failed'] { --chip: var(--bw-failed); --chip-on: var(--bw-failed-on); --reason: var(--bw-failed); }
  [data-chip='working'],
  [data-chip='background'] { --chip: var(--bw-working); --chip-on: var(--bw-working-on); --reason: var(--bw-working); }
  [data-chip='waiting'] { --chip: var(--bw-waiting); --chip-on: var(--bw-waiting-on); --reason: var(--bw-waiting); }
  [data-chip='done'] { --chip: var(--bw-done); --chip-on: var(--bw-done-on); }

  [data-lit][data-chip='needs-you'] {
    --fill: var(--bw-lit-needs-you);
    --ink: var(--bw-lit-needs-you-ink);
    --muted: var(--bw-lit-needs-you-muted);
  }
  [data-lit][data-chip='failed'] {
    --fill: var(--bw-lit-failed);
    --ink: var(--bw-lit-failed-ink);
    --muted: var(--bw-lit-failed-muted);
  }
  [data-lit] {
    --chip: var(--ink);
    --chip-on: var(--fill);
    --reason: var(--ink);
  }
  /* Keyboard focus on a lit element: the page's blue ring all but vanishes
     on amber and red in the dark theme (about 1.1:1), so the ring takes the
     element's own ink, at least 3:1 on its fill (test/tokens.test.ts). */
  [data-lit] a:focus-visible,
  [data-lit] button:focus-visible {
    outline-color: var(--ink);
  }

  .chip {
    flex: none;
    padding: 0.1rem 0.55rem;
    border-radius: var(--bw-radius-pill);
    background: var(--chip);
    color: var(--chip-on);
    font-size: var(--bw-text-xs);
    font-weight: var(--bw-bold);
    line-height: var(--bw-leading);
    white-space: nowrap;
  }
`;

/**
 * What the board and the detail both show above their content: the live
 * pill, the notice when live updates stopped, the warnings, and the focus
 * ring for links and buttons.
 */
export const noticeStyles = css`
  .live {
    margin: 0 0 0 auto;
    padding: 0.15rem 0.7rem;
    border-radius: var(--bw-radius-pill);
    background: var(--bw-line);
    color: var(--bw-ink);
    font-size: var(--bw-text-xs);
    font-weight: var(--bw-bold);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .live[data-state='live'] {
    background: var(--bw-done);
    color: var(--bw-done-on);
  }
  .live[data-state='dropped'] {
    background: var(--bw-drop-bg);
    color: var(--bw-drop-ink);
  }

  .dropped,
  .warnings li {
    margin: 0 0 var(--bw-space-3);
    padding: var(--bw-space-3) var(--bw-space-4);
    border-radius: var(--bw-radius-l);
    font-size: var(--bw-text-m);
    font-weight: var(--bw-semibold);
  }
  .dropped {
    background: var(--bw-drop-bg);
    color: var(--bw-drop-ink);
    font-weight: var(--bw-bold);
  }
  .dropped span {
    font-weight: var(--bw-medium);
  }
  .warnings {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .warnings li {
    background: var(--bw-warn-bg);
    color: var(--bw-warn-ink);
  }
  .warnings li[data-code='roost-down'] {
    background: var(--bw-lit-failed);
    color: var(--bw-lit-failed-ink);
    font-weight: var(--bw-bold);
  }

  a:focus-visible,
  button:focus-visible {
    outline: 3px solid var(--bw-focus);
    outline-offset: 2px;
    border-radius: var(--bw-radius-s);
  }
`;

/**
 * The harness badges (issue #89): our own marks, not the harnesses' logos.
 * Each is a monogram on its harness's colour. The letters differ as well as
 * the colour, so the badges tell apart without colour too. A harness the
 * board does not know gets the neutral badge.
 *
 * The fleet graph (#82) draws its nodes in SVG, so a node takes the SVG
 * badge, `harnessMark`; its side panel takes the HTML one. Both read the
 * same marks and colours.
 */
export const HARNESS_MARK: Readonly<Record<string, string>> = {
  claude: 'CC',
  codex: 'Cx',
  copilot: 'Cp',
  opencode: 'oc',
  pi: 'pi',
  unknown: '?',
};

/** The badge key for a card's harness: its own, or `unknown`. */
export function badgeKey(harness: string | null): string {
  return harness && harness !== 'unknown' && Object.hasOwn(HARNESS_MARK, harness) ? harness : 'unknown';
}

/**
 * A harness's badge. A screen reader reads the harness's name, not the
 * monogram, and a pointer gets the name as a tooltip. Put it beside a
 * heading, not inside: inside, it would join the heading's name.
 */
export function harnessBadge(harness: string | null): TemplateResult {
  const key = badgeKey(harness);
  const name = harnessText(harness);
  return html`<span class="badge" data-harness=${key} role="img" aria-label=${name} title=${name}>${HARNESS_MARK[key]}</span>`;
}

/**
 * The SVG badge's tooltip, one fixed template per badge. Lit cannot put a
 * value inside `<title>` (it reads it as raw text, as it does `<script>`):
 * a value there broke the graph's drawing at the first node. So each title
 * is written out, and test/tokens.test.ts checks each says what
 * harnessText says. A harness the board does not know gets the neutral
 * title; the graph node's own name still says which harness it is.
 */
export const MARK_TITLE: Readonly<Record<string, SVGTemplateResult>> = {
  claude: svg`<title>Claude Code</title>`,
  codex: svg`<title>Codex</title>`,
  copilot: svg`<title>Copilot CLI</title>`,
  opencode: svg`<title>opencode</title>`,
  pi: svg`<title>pi</title>`,
  unknown: svg`<title>unknown harness</title>`,
};

/**
 * A harness's badge inside an SVG, 16 by 12 units, centred on the point it
 * is placed at. The SVG element it sits in says the harness's name (a
 * graph node's label does), so the badge itself is hidden from a screen
 * reader; a pointer still gets the name as a tooltip.
 */
export function harnessMark(harness: string | null): SVGTemplateResult {
  const key = badgeKey(harness);
  return svg`<g class="badge-mark" data-harness=${key} aria-hidden="true">${MARK_TITLE[key]}<rect x="-8" y="-6" width="16" height="12" rx="3"></rect><text text-anchor="middle" dominant-baseline="central">${HARNESS_MARK[key]}</text></g>`;
}

/**
 * The badge's look, HTML and SVG. `--badge` is the HTML badge's height;
 * set it larger beside a larger heading. On a card it sits on the name's
 * baseline.
 */
export const badgeStyles = css`
  .badge {
    --badge-fill: transparent;
    --badge-on: var(--muted, var(--bw-muted));
    display: inline-grid;
    place-items: center;
    flex: none;
    box-sizing: border-box;
    min-width: var(--badge, 1.375rem);
    height: var(--badge, 1.375rem);
    padding: 0 0.22em;
    border-radius: var(--bw-radius-s);
    background: var(--badge-fill);
    color: var(--badge-on);
    font-family: var(--bw-font);
    font-size: calc(var(--badge, 1.375rem) * 0.5);
    font-weight: var(--bw-heavy);
    letter-spacing: -0.02em;
    line-height: 1;
    cursor: default;
    user-select: none;
  }
  [data-harness='claude'] { --badge-fill: var(--bw-harness-claude); --badge-on: var(--bw-harness-claude-on); }
  [data-harness='codex'] { --badge-fill: var(--bw-harness-codex); --badge-on: var(--bw-harness-codex-on); }
  [data-harness='copilot'] { --badge-fill: var(--bw-harness-copilot); --badge-on: var(--bw-harness-copilot-on); }
  [data-harness='opencode'] { --badge-fill: var(--bw-harness-opencode); --badge-on: var(--bw-harness-opencode-on); }
  [data-harness='pi'] { --badge-fill: var(--bw-harness-pi); --badge-on: var(--bw-harness-pi-on); }
  /* Neutral: no fill, a dashed edge, in the quiet ink of what it sits on. */
  .badge[data-harness='unknown'] {
    border: 1.5px dashed currentColor;
  }

  .badge-mark rect {
    fill: var(--badge-fill);
  }
  .badge-mark text {
    fill: var(--badge-on);
    font-family: var(--bw-font);
    font-size: 7.5px;
    font-weight: var(--bw-heavy);
    letter-spacing: -0.02em;
  }
  .badge-mark[data-harness='unknown'] rect {
    fill: var(--bw-surface);
    stroke: var(--bw-muted);
    stroke-width: 1;
    stroke-dasharray: 2 1.5;
  }
  .badge-mark[data-harness='unknown'] text {
    fill: var(--bw-muted);
  }
`;
