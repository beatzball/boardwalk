/**
 * The board: a line that says whether it is live, the warnings, the notice
 * when live updates stopped, and the columns (card spec, sections 7 and 10).
 *
 * Columns sit side by side on a wide screen and stack on a narrow one,
 * ATTENTION first either way. The board renders the same from the server's
 * snapshot and from the live feed; only the live line and the greying
 * differ.
 */
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { BoardView } from '../board/feed-client.js';
import { arrange, drawnColumns } from '../board/columns.js';
import { clockText } from '../board/display.js';
import './bw-column.js';

function liveText(view: BoardView): string {
  switch (view.state) {
    case 'live':
      return 'Live';
    case 'fresh':
      return `As of ${clockText(view.asOf)}`;
    case 'resuming':
      return 'Catching up';
    case 'paused':
      return 'Paused';
    case 'dropped':
      return 'Not live';
  }
}

@customElement('bw-board')
export class BwBoard extends LitElement {
  static styles = css`
    :host {
      display: block;
      padding: 0.9rem 1rem 2rem;
    }
    .top {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0.25rem 1.25rem;
      margin-bottom: 0.9rem;
    }
    h1 {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 750;
      letter-spacing: -0.01em;
    }
    .summary {
      margin: 0;
      color: var(--bw-muted);
      font-size: 0.875rem;
    }
    .live {
      margin: 0 0 0 auto;
      color: var(--bw-muted);
      font-size: 0.8125rem;
      font-variant-numeric: tabular-nums;
    }
    .live::before {
      content: '';
      display: inline-block;
      width: 0.5rem;
      height: 0.5rem;
      margin-right: 0.4rem;
      border-radius: 50%;
      border: 1.5px solid var(--bw-muted);
      box-sizing: border-box;
      vertical-align: 0.05em;
    }
    .live[data-state='live']::before {
      border-color: var(--bw-done);
      background: var(--bw-done);
    }
    .live[data-state='dropped'] {
      color: var(--bw-drop-ink);
    }

    .dropped,
    .warnings li {
      margin: 0 0 0.6rem;
      padding: 0.55rem 0.8rem;
      border-radius: 6px;
      font-size: 0.875rem;
      line-height: 1.45;
    }
    .dropped {
      background: var(--bw-drop-bg);
      color: var(--bw-drop-ink);
      font-weight: 550;
    }
    .dropped span {
      font-weight: 400;
    }
    .warnings {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .warnings li {
      background: var(--bw-warn-bg);
      border-left: 4px solid var(--bw-needs-you);
    }
    .warnings li[data-code='roost-down'] {
      border-left-color: var(--bw-failed);
      font-weight: 550;
    }

    .columns {
      display: flex;
      gap: 0.75rem;
      align-items: stretch;
      transition: opacity 0.2s, filter 0.2s;
    }
    .columns > bw-column {
      flex: 1 1 0;
      min-width: 13.5rem;
    }
    /* An old board is never shown as current: greyed at once after a drop,
       and after a short wait while a returning tab catches up, so a quick
       reconnect does not flash. */
    .columns[data-state='dropped'] {
      opacity: 0.5;
      filter: grayscale(1);
    }
    .columns[data-state='resuming'] {
      opacity: 0.5;
      filter: grayscale(1);
      transition-delay: 1.5s;
    }
    @media (max-width: 47.99rem) {
      :host {
        padding: 0.75rem 0.6rem 1.5rem;
      }
      .columns {
        flex-direction: column;
      }
      .columns > bw-column {
        min-width: 0;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .columns {
        transition: none;
      }
    }
  `;

  @property({ attribute: false }) view: BoardView | null = null;

  render() {
    const view = this.view;
    if (!view) return nothing;
    const columns = arrange(view.cards);
    const needYou = (columns.get('attention')?.length ?? 0) + (columns.get('waiting')?.length ?? 0);
    const total = view.cards.length;
    return html`
      <header class="top">
        <h1>boardwalk</h1>
        <p class="summary">
          ${total === 1 ? '1 agent' : `${total} agents`}${needYou ? `, ${needYou} ${needYou === 1 ? 'needs' : 'need'} you` : ''}
        </p>
        <p class="live" data-state=${view.state}>${liveText(view)}</p>
      </header>
      ${view.state === 'dropped'
        ? html`<p class="dropped" role="alert">
            Live updates stopped at ${clockText(view.asOf)}. The board below is from then.
            <span>${view.retryAt !== null ? `Next try at ${clockText(view.retryAt)}.` : 'Trying again now.'}</span>
          </p>`
        : nothing}
      ${view.warnings.length
        ? html`<ul class="warnings" aria-label="Warnings">
            ${view.warnings.map((w) => html`<li data-code=${w.code}>${w.text}</li>`)}
          </ul>`
        : nothing}
      <div class="columns" data-state=${view.state}>
        ${drawnColumns(columns).map(
          (c) => html`<bw-column .column=${c} .cards=${columns.get(c)!} .now=${view.now}></bw-column>`,
        )}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'bw-board': BwBoard;
  }
}
