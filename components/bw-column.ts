/**
 * One column of the board: its name, how many cards it holds, and the cards
 * in roost's layout order (card spec, section 7). DONE draws its four
 * groups, each under its own heading, and leaves out an empty group. An
 * empty column says what that means rather than nothing.
 *
 * The cards are drawn here, in this shadow root, with one copy of the card
 * stylesheet for all of them (components/card-view.ts says why, #55).
 *
 * With the board filtered by session (issue #81), the column draws only the
 * cards it is given, and says how many more it holds in hidden sessions, so
 * a hidden agent that needs you is still counted where you look for it.
 * Grouped by session, each session's cards sit under a small heading, in
 * roost's order; in DONE, inside each of DONE's groups.
 */
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import type { Card, Column } from '../board/card.js';
import { doneGroups } from '../board/columns.js';
import { COLUMN_EMPTY, COLUMN_LABEL, GROUP_LABEL, hiddenText } from '../board/display.js';
import { bySession } from '../board/sessions.js';
import { cardStyles, cardView } from './card-view.js';
import { badgeStyles, noticeStyles, stateStyles, visuallyHidden } from './tokens.js';

@customElement('bw-column')
export class BwColumn extends LitElement {
  static styles = [
    visuallyHidden,
    stateStyles,
    noticeStyles,
    badgeStyles,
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
      /* How many more this column holds in hidden sessions. In ATTENTION it
         is lit, as the cards it stands for would be. */
      .hidden {
        margin: 0 0 var(--bw-space-3);
        color: var(--bw-muted);
        font-size: var(--bw-text-s);
        font-weight: var(--bw-semibold);
      }
      :host([column='attention']) .hidden {
        display: inline-block;
        padding: 0.2rem 0.75rem;
        border-radius: var(--bw-radius-pill);
        background: var(--bw-lit-needs-you);
        color: var(--bw-lit-needs-you-ink);
        font-weight: var(--bw-bold);
      }
      :host([column='waiting']) .hidden {
        color: var(--bw-waiting);
        font-weight: var(--bw-bold);
      }
      /* A session's heading, when the column is grouped by session. */
      .session-head {
        margin: var(--bw-space-4) 0 var(--bw-space-2);
        color: var(--bw-muted);
        font-size: var(--bw-text-s);
        font-weight: var(--bw-bold);
      }
      /* The first heading of a run sits close to what is above it. */
      section > h3.session-head:first-of-type,
      .sessions > .session-head:first-child {
        margin-top: 0;
      }
    `,
  ];

  @property({ reflect: true }) column: Column = 'idle';
  @property({ attribute: false }) cards: Card[] = [];
  /** The clock for ages, epoch milliseconds. */
  @property({ type: Number }) now = 0;
  /** Set while the column holds a card, for the ATTENTION bar. */
  @property({ type: Boolean, reflect: true }) filled = false;
  /** Cards in this column excluded by the active filters. */
  @property({ type: Number }) hiddenCount = 0;
  @property({ type: Boolean }) readFiltered = false;
  /** Group the cards under a heading per session (issue #81). */
  @property({ type: Boolean }) grouped = false;
  /** The board's filter as a query, for each card's link (issue #81). */
  @property({ attribute: false }) linkSearch = '';

  protected willUpdate(): void {
    this.filled = this.cards.length > 0;
  }

  /** `group`: the DONE group's heading, which names the list for a screen reader and a test. */
  private list(cards: Card[], group?: string) {
    return html`<div class="cards" role=${group ? 'group' : nothing} aria-label=${group ?? nothing}>
      ${repeat(
        cards,
        (c) => c.key,
        (c) => cardView(c, this.now, this.linkSearch),
      )}
    </div>`;
  }

  /**
   * `cards` under a heading per session. `head` is the heading's level: h3
   * in a column, h4 inside one of DONE's groups. Each session's list is
   * named after its heading.
   */
  private sessions(cards: Card[], head: 'h3' | 'h4') {
    return bySession(cards).map(
      (s) => html`${head === 'h3'
          ? html`<h3 class="session-head sensitive">${s.label}</h3>`
          : html`<h4 class="session-head sensitive">${s.label}</h4>`}
        ${this.list(s.cards, s.label)}`,
    );
  }

  private doneGroup(group: string, cards: Card[]) {
    if (!this.grouped) return this.list(cards, group);
    return html`<div class="sessions" role="group" aria-label=${group}>${this.sessions(cards, 'h4')}</div>`;
  }

  render() {
    const label = COLUMN_LABEL[this.column];
    // A column with nothing shown says what that means, unless the filter
    // hides cards here: then the line about them says it instead.
    const body =
      this.cards.length === 0
        ? this.hiddenCount
          ? nothing
          : html`<p class="empty">${COLUMN_EMPTY[this.column]}</p>`
        : this.column === 'done'
          ? doneGroups(this.cards).map(
              (g) => html`<h3>${GROUP_LABEL[g.group]}</h3>
                ${this.doneGroup(GROUP_LABEL[g.group], g.cards)}`,
            )
          : this.grouped
            ? this.sessions(this.cards, 'h3')
            : this.list(this.cards);
    return html`
      <section aria-label=${label}>
        <h2>${label} ${this.cards.length ? html`<span class="count">${this.cards.length}</span>` : nothing}</h2>
        ${this.hiddenCount ? html`<p class="hidden">${hiddenText(this.hiddenCount, this.readFiltered)}</p>` : nothing} ${body}
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'bw-column': BwColumn;
  }
}
