/**
 * The board's colours and type, as CSS custom properties on the page. Custom
 * properties pass into every shadow root below, so the board, its columns
 * and its cards read one set. Light and dark follow the system setting.
 *
 * System fonts only: the board must work with no network, and it loads
 * nothing from anywhere else.
 *
 * The idea: a calm board that is loud in one place. Every column is the
 * same quiet grey-green, except ATTENTION when it holds a card, which takes a
 * warm band. Each card's left edge is the colour of its state.
 */
import { css } from 'lit';

export const tokens = css`
  :host {
    --bw-font: system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', sans-serif;
    --bw-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;

    --bw-bg: #e7ecea;
    --bw-column: #dfe6e3;
    --bw-surface: #fafbfa;
    --bw-ink: #1d2b2f;
    --bw-muted: #56666a;
    --bw-line: #c6d1cd;
    --bw-focus: #1d5f7a;

    --bw-attention-band: #f6e3cf;
    --bw-attention-ink: #8a4a00;
    --bw-drop-bg: #fff4d6;
    --bw-drop-ink: #5c4200;
    --bw-warn-bg: #f3ead8;

    --bw-needs-you: #9a5300;
    --bw-needs-you-bg: #fbe8cf;
    --bw-failed: #a4262c;
    --bw-failed-bg: #f8dedd;
    --bw-working: #1d5f7a;
    --bw-working-bg: #d9ebf2;
    --bw-waiting: #5b4a8b;
    --bw-waiting-bg: #e7e2f4;
    --bw-done: #2f6b3f;
    --bw-done-bg: #dcefe1;
    --bw-quiet: #56666a;
    --bw-quiet-bg: #e2e8e6;

    color: var(--bw-ink);
    font-family: var(--bw-font);
  }

  @media (prefers-color-scheme: dark) {
    :host {
      --bw-bg: #11191c;
      --bw-column: #162024;
      --bw-surface: #1c272b;
      --bw-ink: #dbe4e2;
      --bw-muted: #96a6a9;
      --bw-line: #2c3a3e;
      --bw-focus: #8ccbe3;

      --bw-attention-band: #33261a;
      --bw-attention-ink: #f0b566;
      --bw-drop-bg: #3a3014;
      --bw-drop-ink: #f5dc93;
      --bw-warn-bg: #2b2619;

      --bw-needs-you: #f0b566;
      --bw-needs-you-bg: #3a2a12;
      --bw-failed: #f19a9a;
      --bw-failed-bg: #3b1c1e;
      --bw-working: #8ccbe3;
      --bw-working-bg: #16313b;
      --bw-waiting: #c3b4ee;
      --bw-waiting-bg: #2a2440;
      --bw-done: #95d3a5;
      --bw-done-bg: #1a3322;
      --bw-quiet: #a9b6b8;
      --bw-quiet-bg: #243034;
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
