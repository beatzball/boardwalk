/**
 * One column of the board: its name, how many cards it holds, and the cards
 * in roost's layout order (card spec, section 7). DONE draws its four
 * groups, each under its own heading, and leaves out an empty group. An
 * empty column says what that means rather than nothing.
 *
 * The cards are drawn here, in this shadow root, with one copy of the card
 * stylesheet for all of them (components/card-view.ts says why, #55).
 */
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import type { Card, Column } from '../board/card.js';
import { doneGroups } from '../board/columns.js';
import { COLUMN_EMPTY, COLUMN_LABEL, GROUP_LABEL } from '../board/display.js';
import { cardStyles, cardView } from './card-view.js';
import { noticeStyles, stateStyles, visuallyHidden } from './tokens.js';

@customElement('bw-column')
export class BwColumn extends LitElement {
  static styles = [
    visuallyHidden,
    stateStyles,
    noticeStyles,
    cardStyles,
    css`
      :host {
        display: block;
        min-width: 0;
        /* The colour of the bar under the column's name. */
        --lane: var(--bw-quiet);
      }
      :host([column='waiting']) { --lane: var(--bw-waiting); }
      :host([column='working']) { --lane: var(--bw-working); }
      :host([column='done']) { --lane: var(--bw-done); }
      /* ATTENTION's bar lights only when it holds a card, as its cards do. */
      :host([column='attention'][filled]) { --lane: var(--bw-lit-needs-you); }
      section {
        height: 100%;
        box-sizing: border-box;
      }
      /* The column's name is big, over a thick bar in the column's colour. */
      h2 {
        display: flex;
        align-items: baseline;
        gap: var(--bw-space-2);
        margin: 0 0 0.85rem;
        padding-bottom: 0.45rem;
        border-bottom: var(--bw-bar) solid var(--lane);
        font-size: var(--bw-text-xl);
        font-weight: var(--bw-heavy);
        letter-spacing: -0.02em;
        line-height: 1.2;
      }
      .count {
        color: var(--bw-muted);
        font-weight: var(--bw-medium);
        font-variant-numeric: tabular-nums;
      }
      /* DONE's group headings. */
      section > h3 {
        margin: var(--bw-space-5) 0 var(--bw-space-2);
        font-size: var(--bw-text-m);
        font-weight: var(--bw-bold);
      }
      section > h3:first-of-type {
        margin-top: 0;
      }
      .cards {
        display: grid;
        gap: var(--bw-space-3);
      }
      .empty {
        margin: 0;
        color: var(--bw-muted);
        font-size: var(--bw-text-m);
      }
    `,
  ];

  @property({ reflect: true }) column: Column = 'idle';
  @property({ attribute: false }) cards: Card[] = [];
  /** The clock for ages, epoch milliseconds. */
  @property({ type: Number }) now = 0;
  /** Set while the column holds a card, for the ATTENTION bar. */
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
        (c) => cardView(c, this.now),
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
