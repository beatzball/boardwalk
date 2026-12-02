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
import { noticeStyles } from './tokens.js';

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
  static styles = [
    noticeStyles,
    css`
      :host {
        display: block;
        padding: var(--bw-space-5) var(--bw-space-6) 2.5rem;
      }
      /* The board's name, the summary and the live pill on one line. A row
         that needs the whole width (the session chips, #81) sets
         flex-basis: 100% and wraps under it. */
      .top {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: var(--bw-space-1) var(--bw-space-5);
        margin-bottom: var(--bw-space-5);
      }
      h1 {
        margin: 0;
        font-size: var(--bw-text-2xl);
        font-weight: var(--bw-heavy);
        letter-spacing: -0.03em;
        line-height: 1.2;
      }
      .summary {
        margin: 0;
        font-size: var(--bw-text-l);
        font-weight: var(--bw-semibold);
      }
      .live {
        align-self: center;
      }

      .columns {
        display: flex;
        gap: var(--bw-space-5);
        align-items: stretch;
        transition: opacity var(--bw-quick), filter var(--bw-quick);
      }
      .columns > bw-column {
        flex: 1 1 0;
        min-width: 14rem;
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
          padding: var(--bw-space-4) var(--bw-space-3) var(--bw-space-6);
        }
        .columns {
          flex-direction: column;
          gap: 1.75rem;
        }
        .columns > bw-column {
          min-width: 0;
        }
      }
    `,
  ];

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
