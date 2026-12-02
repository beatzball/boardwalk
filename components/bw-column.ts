/**
 * One column of the board: its name, how many cards it holds, and the cards
 * in roost's layout order (card spec, section 7). DONE draws its four
 * groups, each under its own heading, and leaves out an empty group. An
 * empty column says what that means rather than nothing.
 */
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import type { Card, Column } from '../board/card.js';
import { doneGroups } from '../board/columns.js';
import { COLUMN_EMPTY, COLUMN_LABEL, GROUP_LABEL } from '../board/display.js';
import './bw-card.js';

@customElement('bw-column')
export class BwColumn extends LitElement {
  static styles = css`
    :host {
      display: block;
      min-width: 0;
    }
    section {
      height: 100%;
      box-sizing: border-box;
      padding: 0.75rem 0.6rem 1rem;
      border-radius: 8px;
      background: var(--bw-column);
    }
    :host([column='attention'][filled]) section {
      background: var(--bw-attention-band);
    }
    h2 {
      display: flex;
      align-items: baseline;
      gap: 0.5rem;
      margin: 0 0.15rem 0.65rem;
      font-size: 0.9375rem;
      font-weight: 700;
      letter-spacing: 0.01em;
    }
    :host([column='attention'][filled]) h2 {
      color: var(--bw-attention-ink);
    }
    .count {
      color: var(--bw-muted);
      font-weight: 500;
      font-variant-numeric: tabular-nums;
    }
    h3 {
      margin: 0.9rem 0.15rem 0.45rem;
      color: var(--bw-muted);
      font-size: 0.8125rem;
      font-weight: 600;
    }
    h3:first-of-type {
      margin-top: 0;
    }
    .cards {
      display: grid;
      gap: 0.5rem;
    }
    .empty {
      margin: 0 0.15rem;
      color: var(--bw-muted);
      font-size: 0.8125rem;
    }
  `;

  @property({ reflect: true }) column: Column = 'idle';
  @property({ attribute: false }) cards: Card[] = [];
  /** The clock for ages, epoch milliseconds. */
  @property({ type: Number }) now = 0;
  /** Set while the column holds a card, for the ATTENTION band. */
  @property({ type: Boolean, reflect: true }) filled = false;

  protected willUpdate(): void {
    this.filled = this.cards.length > 0;
  }

  /** `group`: the DONE group's heading, which names the list for a screen reader and a test. */
  private list(cards: Card[], group?: string) {
    return html`<div class="cards" role=${group ? 'group' : nothing} aria-label=${group ?? nothing}>
      ${repeat(
        cards,
        (c) => c.key,
        (c) => html`<bw-card .card=${c} .now=${this.now}></bw-card>`,
      )}
    </div>`;
  }

  render() {
    const label = COLUMN_LABEL[this.column];
    const body =
      this.cards.length === 0
        ? html`<p class="empty">${COLUMN_EMPTY[this.column]}</p>`
        : this.column === 'done'
          ? doneGroups(this.cards).map(
              (g) => html`<h3>${GROUP_LABEL[g.group]}</h3>
                ${this.list(g.cards, GROUP_LABEL[g.group])}`,
            )
          : this.list(this.cards);
    return html`
      <section aria-label=${label}>
        <h2>${label} ${this.cards.length ? html`<span class="count">${this.cards.length}</span>` : nothing}</h2>
        ${body}
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'bw-column': BwColumn;
  }
}
