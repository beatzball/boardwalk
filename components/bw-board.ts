/**
 * The board: a line that says whether it is live, the warnings, the notice
 * when live updates stopped, and the columns (card spec, sections 7 and 10).
 *
 * Columns sit side by side on a screen 1024 px wide or more, sharing the
 * width, and stack on a narrower one, ATTENTION first either way. Below
 * 1024 px five columns are too narrow to read (PR #85 review). The board
 * renders the same from the server's snapshot and from the live feed; only
 * the live line and the greying differ.
 *
 * With more than one tmux session on the board, a row of session chips
 * under the name filters it (issue #81): the board shows only the sessions
 * whose chips are selected, or every session while none is (issue #102).
 * The board only draws the filter it is given and says when it changes
 * (`bw-filter`); the page keeps it, in the URL and the browser. Cards the
 * filter hides are counted, never lost: the summary says how many that need
 * you are hidden, each column says how many more it holds, and a session's
 * chip is marked while one of its agents needs you.
 */
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { BoardView } from '../board/feed-client.js';
import { arrange, drawnColumns } from '../board/columns.js';
import { clockText, showingText, summaryText } from '../board/display.js';
import {
  NO_FILTER,
  needsYou,
  searchWithFilter,
  selecting,
  sessionSelected,
  sessionOf,
  sessionsOf,
  shows,
  toggled,
  type SessionFilter,
} from '../board/sessions.js';
import './bw-column.js';
import { noticeStyles, visuallyHidden } from './tokens.js';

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
    visuallyHidden,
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
      .graph-link {
        color: var(--bw-focus);
        font-size: var(--bw-text-s);
        font-weight: var(--bw-semibold);
      }
      .live {
        align-self: center;
      }

      /* The session chips: a row of their own under the name. */
      .reading, .sessions {
        flex-basis: 100%;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--bw-space-2);
        margin-top: var(--bw-space-3);
      }
      .reading button, .sessions button {
        display: inline-flex;
        align-items: center;
        gap: 0.4rem;
        flex: none;
        padding: 0.25rem 0.8rem;
        border: var(--bw-edge) solid var(--bw-line);
        border-radius: var(--bw-radius-pill);
        background: var(--bw-surface);
        color: var(--bw-ink);
        font: inherit;
        font-size: var(--bw-text-s);
        font-weight: var(--bw-semibold);
        line-height: var(--bw-leading);
        cursor: pointer;
        transition: border-color var(--bw-quick), background-color var(--bw-quick);
      }
      .reading button:hover, .sessions button:hover {
        border-color: var(--bw-ink);
      }
      /* A chip that is on, filled as Signal's pills are: a selected
         session, "All" while no session is selected, and "Group by
         session" while it groups. A chip that is off stays plain, never
         struck through: off means "not selected", not "hidden" (#102). */
      .reading button[aria-pressed='true'], .sessions button[aria-pressed='true'] {
        border-color: var(--bw-ink);
        background: var(--bw-ink);
        color: var(--bw-surface);
      }
      .sessions .n {
        color: var(--bw-muted);
        font-weight: var(--bw-medium);
        font-variant-numeric: tabular-nums;
      }
      .sessions button[aria-pressed='true'] .n {
        color: var(--bw-line);
      }
      /* A session with an agent that needs you, selected or not. */
      .sessions .need {
        width: 0.6rem;
        height: 0.6rem;
        border-radius: 50%;
        background: var(--bw-lit-needs-you);
        box-shadow: 0 0 0 2px var(--bw-needs-you);
      }
      .sessions .grouping {
        margin-left: auto;
      }
      /* Always there while the chips are, so a screen reader hears it
         change; empty, and out of the way, while nothing is hidden. */
      .showing:empty {
        display: none;
      }
      .showing {
        flex-basis: 100%;
        margin: var(--bw-space-2) 0 0;
        color: var(--bw-muted);
        font-size: var(--bw-text-s);
        font-weight: var(--bw-semibold);
      }

      .columns {
        display: flex;
        gap: var(--bw-space-5);
        align-items: stretch;
        transition: opacity var(--bw-quick), filter var(--bw-quick);
      }
      /* Every column takes an equal share of the row, and shrinks with it:
         a minimum width pushed DONE off a 1200 px screen (PR #85 review). */
      .columns > bw-column {
        flex: 1 1 0;
        min-width: 0;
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
      /* A row of five that only just fits: closer gaps and edges. */
      @media (min-width: 64rem) and (max-width: 79.99rem) {
        :host {
          padding-left: var(--bw-space-4);
          padding-right: var(--bw-space-4);
        }
        .columns {
          gap: var(--bw-space-3);
        }
      }
      @media (max-width: 47.99rem) {
        /* On a phone the chips scroll sideways in one line. */
        .sessions {
          flex-wrap: nowrap;
          overflow-x: auto;
          margin-left: calc(-1 * var(--bw-space-3));
          margin-right: calc(-1 * var(--bw-space-3));
          padding: 0.2rem var(--bw-space-3);
          scrollbar-width: none;
        }
        .sessions .grouping {
          margin-left: 0;
        }
      }
      @media (max-width: 63.99rem) {
        :host {
          padding: var(--bw-space-4) var(--bw-space-3) var(--bw-space-6);
        }
        .columns {
          flex-direction: column;
          gap: 1.75rem;
        }
      }
    `,
  ];

  @property({ attribute: false }) view: BoardView | null = null;
  /** Which sessions to show, and whether to group by session (issue #81). */
  @property({ attribute: false }) filter: SessionFilter = NO_FILTER;

  /** Says the person changed the filter; the page keeps it and hands it back. */
  private change(next: SessionFilter): void {
    this.dispatchEvent(new CustomEvent<SessionFilter>('bw-filter', { detail: next }));
  }

  @state() private unreadOnly = false;
  @state() private needOnly = false;

  private readonly jump = (event: KeyboardEvent) => {
    if (event.key !== 'n' || event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented) return;
    if ((event.composedPath()[0] as HTMLElement)?.matches('input, textarea, select, [contenteditable]')) return;
    event.preventDefault();
    this.nextAgent();
  };

  connectedCallback(): void {
    super.connectedCallback();
    if (typeof document !== 'undefined') document.addEventListener('keydown', this.jump);
  }

  disconnectedCallback(): void {
    if (typeof document !== 'undefined') document.removeEventListener('keydown', this.jump);
    super.disconnectedCallback();
  }

  // A click focuses Next before its handler runs. Keep the last target
  // by URL so a feed reorder or a session regroup can replace the link.
  private lastJump: string | null = null;

  private rememberAgent(event: FocusEvent): void {
    const link = event.composedPath()[0];
    if (link instanceof HTMLAnchorElement && link.matches('article[data-needs] h3 a')) this.lastJump = link.href;
  }

  private nextAgent(): void {
    const links = Array.from(this.renderRoot.querySelectorAll('bw-column')).flatMap(column =>
      Array.from(column.shadowRoot?.querySelectorAll<HTMLAnchorElement>('article[data-needs] h3 a') ?? []));
    if (!links.length) return;
    // Moves inside one column's shadow root need not bubble a focus
    // change to the board. Prefer the link that still has keyboard focus.
    const focused = links.findIndex(link => link.matches(':focus'));
    const current = focused >= 0 ? focused : links.findIndex(link => link.href === this.lastJump);
    const next = links[(current + 1) % links.length];
    if (!next) return;
    this.lastJump = next.href;
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'center' });
  }

  private chips(view: BoardView, filter: SessionFilter, matching: BoardView['cards'], shown: BoardView['cards']) {
    const filtered = selecting(filter);
    const reading = this.unreadOnly || this.needOnly;
    const onBoard = new Set(view.cards.map(sessionOf));
    if (onBoard.size < 2 && !filtered && !filter.grouped && !reading) return nothing;
    // The number counts matches, but a dialog still needs an answer
    // after it has been read. Keep the warning for the whole session.
    const sessions = sessionsOf(view.cards, filter.only ?? []);
    if (reading) {
      const counts = new Map(sessionsOf(matching).map(s => [s.key, s.cards]));
      for (const session of sessions) session.cards = counts.get(session.key) ?? 0;
    }
    const shownSessions = new Set(shown.map(sessionOf)).size;
    return html`<div class="sessions" role="group" aria-label="Sessions">
        <button
          type="button"
          aria-pressed=${filtered ? 'false' : 'true'}
          @click=${() => this.change({ ...filter, only: null })}
        >
          All <span class="n">${matching.length}</span>
        </button>
        ${sessions.map(
          (s) => html`<button
            type="button"
            class="session"
            aria-pressed=${sessionSelected(filter, s.key) ? 'true' : 'false'}
            @click=${() => this.change(toggled(filter, s.key))}
          >
            <span class="sensitive">${s.label}</span> <span class="n">${s.cards}</span>${s.needYou
              ? html`<span class="need" aria-hidden="true"></span
                  ><span class="vh">, ${s.needYou} ${s.needYou === 1 ? 'needs' : 'need'} you</span>`
              : nothing}
          </button>`,
        )}
        <button
          type="button"
          class="grouping"
          aria-pressed=${filter.grouped ? 'true' : 'false'}
          @click=${() => this.change({ ...filter, grouped: !filter.grouped })}
        >
          Group by session
        </button>
      </div>
      <p class="showing" role="status">${filtered || reading
        ? showingText(shownSessions, onBoard.size, shown.length, view.cards.length, reading)
        : nothing}</p>`;
  }

  render() {
    const view = this.view;
    if (!view) return nothing;
    const filter = this.filter;
    const reading = this.unreadOnly || this.needOnly;
    const matching = reading
      ? view.cards.filter(c => (!this.unreadOnly || c.unread) && (!this.needOnly || needsYou(c)))
      : view.cards;
    const shown = selecting(filter) ? matching.filter(c => shows(filter, c)) : matching;
    const columns = arrange(shown);
    const all = arrange(view.cards);
    // Every agent counts in the summary, shown or not, so a filter never
    // hides that one needs you; it only says how many of those are hidden.
    const needYou = view.cards.filter(needsYou).length;
    const hiddenNeedYou = needYou - shown.filter(needsYou).length;
    // A card's link carries the filter, so the card's "Back to the board"
    // comes back to this view, not to what the browser kept (PR #90 review).
    const linkSearch = searchWithFilter('', filter);
    return html`
      <header class="top">
        <h1>boardwalk</h1>
        <p class="summary">${summaryText(view.cards.length, needYou, hiddenNeedYou, reading)}</p>
        <a class="graph-link" href="/graph">Fleet graph</a>
        <p class="live" data-state=${view.state}>${liveText(view)}</p>
        <div class="reading" role="group" aria-label="Read status">
          <button aria-pressed=${!this.unreadOnly} @click=${() => this.unreadOnly = false}>All</button>
          <button aria-pressed=${this.unreadOnly} @click=${() => this.unreadOnly = true}>Unread</button>
          <button aria-pressed=${this.needOnly} @click=${() => this.needOnly = !this.needOnly}>Needs you</button>
          <button aria-keyshortcuts="n" @click=${this.nextAgent}>Next <kbd>N</kbd></button>
          <button @click=${() => this.dispatchEvent(new CustomEvent('bw-read-all'))}>Mark all read</button>
        </div>
        ${this.unreadOnly && !shown.length ? html`<p role="status">No unread cards match these filters.</p>` : nothing}
        ${this.chips(view, filter, matching, shown)}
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
      <div class="columns" @focusin=${this.rememberAgent} data-state=${view.state}>
        ${drawnColumns(all).map(
          (c) =>
            html`<bw-column
              .column=${c}
              .cards=${columns.get(c)!}
              .now=${view.now}
              .hiddenCount=${all.get(c)!.length - columns.get(c)!.length}
              .readFiltered=${reading}
              .grouped=${filter.grouped}
              .linkSearch=${linkSearch}
            ></bw-column>`,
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
