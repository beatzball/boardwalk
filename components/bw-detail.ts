/**
 * The card detail (issue #8): the card's name and state, then its whole
 * conversation, newest first (#88), with a button at the bottom for the
 * messages before the newest page.
 *
 * A new message goes in at the top. When the reader has scrolled down from
 * the newest message, the page scrolls by as much as the messages above
 * moved, so what they are reading stays where it was. The page does this
 * itself, not through the browser's scroll anchoring, which not every
 * browser has.
 *
 * Read-only: nothing here acts on an agent. The agent's words arrive as HTML
 * the server rendered from Markdown with raw HTML escaped
 * (server/board/markdown.ts), and only those go in through `unsafeHTML`.
 * Everything else, prompts, commands, errors, roost's screen and stale
 * replies included, is bound as text. Every element that shows what a chat
 * says or where it runs carries the `sensitive` class (card spec, "Words
 * used here").
 *
 * The page's own styles are all in this file. Colour, type, space, shape
 * and motion come from components/tokens.ts, as do the live pill, the
 * notices and the state colours of the head, which the board shares.
 */
import { reviewLine } from './card-view.js';
import { LitElement, css, html, isServer, nothing, type PropertyValues } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import type { Card, Warning } from '../board/card.js';
import type { CardDetail, DetailMessage, OtherRead } from '../board/detail.js';
import {
  CHIP_LABEL,
  OUTSIDE_LINE,
  clockText,
  dirText,
  harnessText,
  nameText,
  projectText,
  reasonText,
} from '../board/display.js';
import type { LiveState } from '../board/feed-client.js';
import { badgeStyles, harnessBadge, noticeStyles, stateStyles, visuallyHidden } from './tokens.js';

/** The live line, as the board says it (components/bw-board.ts). */
function liveText(state: LiveState, asOf: number): string {
  switch (state) {
    case 'live':
      return 'Live';
    case 'fresh':
      return `As of ${clockText(asOf)}`;
    case 'resuming':
      return 'Catching up';
    case 'paused':
      return 'Paused';
    case 'dropped':
      return 'Not live';
  }
}

const STATUS_LINE: Partial<Record<CardDetail['status'], string>> = {
  closed: 'This pane has closed. Its transcript and the replies roost kept are still read.',
  outside: OUTSIDE_LINE,
};

function whoText(m: DetailMessage, harness: string | null): string {
  switch (m.role) {
    case 'user':
      return 'Prompt';
    case 'shell':
      return 'Shell command';
    case 'error':
      return 'API error';
    case 'assistant':
      return harnessText(harness);
  }
}

function roostText(m: DetailMessage): string | null {
  if (!m.roost) return null;
  const turn = m.roost.turn !== null ? `, turn ${m.roost.turn}` : '';
  if (m.roost.final) return `the reply roost recorded${turn}`;
  const n = m.roost.background;
  const running = n === null ? 'background work still runs' : `${n} background ${n === 1 ? 'task' : 'tasks'} still run`;
  return `the main reply roost recorded${turn}; ${running}`;
}

function otherLabel(o: OtherRead): string {
  if (o.kind === 'screen') return 'roost has no recorded reply for this pane. This is what its screen shows, not a reply.';
  const turn = o.turn !== null ? ` (turn ${o.turn})` : '';
  const now = o.state ? ` The pane is ${o.state} now.` : '';
  return `roost's last recorded reply is from an earlier turn${turn}, not this one.${now}`;
}

export const detailStyles = css`
  :host {
    display: block;
    max-width: 52rem;
    margin: 0 auto;
    padding: var(--bw-space-5) var(--bw-space-6) 3rem;
    font-size: var(--bw-text-m);
    /* The page keeps the reader's place itself (see the file comment); the
       browser's own anchoring would move it a second time. */
    overflow-anchor: none;
  }
  p { margin: 0; }
  a {
    color: var(--bw-focus);
    font-weight: var(--bw-semibold);
  }

  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--bw-space-1) var(--bw-space-5);
    margin-bottom: var(--bw-space-5);
  }

  .review { display: flex; flex-wrap: wrap; gap: 0.75em; }
  .review .vh { position: absolute; clip-path: inset(50%); }
  /* The card, as the board draws it but bigger: lit when it is in
     ATTENTION (stateStyles in tokens.ts). */
  .head {
    margin-bottom: var(--bw-space-6);
    padding: var(--bw-space-4) var(--bw-space-5);
    border: var(--bw-edge) solid var(--bw-line);
    border-radius: var(--bw-radius-l);
    background: var(--fill);
    color: var(--ink);
  }
  .head[data-chip='waiting'] {
    border-color: var(--bw-waiting);
  }
  .head[data-lit] {
    border-color: var(--fill);
    box-shadow: var(--bw-raise);
  }
  .title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--bw-space-1) var(--bw-space-3);
    /* The badge, sized to the title. */
    --badge: 1.875rem;
  }
  h1 {
    margin: 0;
    font-size: var(--bw-text-2xl);
    font-weight: var(--bw-heavy);
    letter-spacing: -0.03em;
    line-height: 1.2;
  }
  .reason {
    margin-top: var(--bw-space-2);
    color: var(--reason);
    font-weight: var(--bw-bold);
  }
  .head[data-chip='idle'] .reason,
  .head[data-chip='unknown'] .reason,
  .head[data-chip='interrupted'] .reason,
  .head[data-chip='done'] .reason {
    color: var(--muted);
    font-weight: var(--bw-medium);
  }
  .where,
  .who {
    display: flex;
    flex-wrap: wrap;
    gap: 0.1rem var(--bw-space-3);
  }
  .where,
  .dir,
  .status {
    margin-top: var(--bw-space-1);
    color: var(--muted);
    font-size: var(--bw-text-s);
    font-weight: var(--bw-medium);
  }
  .where {
    margin-top: var(--bw-space-2);
  }
  .dir {
    font-family: var(--bw-mono);
    font-size: var(--bw-text-xs);
  }

  .earlier {
    margin: var(--bw-space-4) 0 0;
  }
  button {
    padding: 0.35rem 0.9rem;
    border: var(--bw-edge) solid var(--bw-line);
    border-radius: var(--bw-radius-pill);
    background: var(--bw-surface);
    color: var(--bw-ink);
    font: inherit;
    font-size: var(--bw-text-s);
    font-weight: var(--bw-semibold);
    cursor: pointer;
    transition: border-color var(--bw-quick);
  }
  button:hover:not(:disabled) {
    border-color: var(--bw-ink);
  }
  button:disabled {
    cursor: default;
    opacity: 0.6;
  }

  ol.messages {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .msg {
    margin: 0 0 var(--bw-space-3);
    padding: var(--bw-space-3) var(--bw-space-4);
    border: var(--bw-edge) solid var(--bw-line);
    border-radius: var(--bw-radius-l);
    background: var(--bw-surface);
    overflow-wrap: anywhere;
  }
  /* What you asked: tinted, so the turns read apart at a glance. */
  .msg.user {
    border-color: var(--bw-prompt-bg);
    background: var(--bw-prompt-bg);
  }
  .msg.error {
    border-color: var(--bw-failed);
  }
  .who {
    margin-bottom: var(--bw-space-1);
    color: var(--bw-muted);
    font-size: var(--bw-text-xs);
    font-weight: var(--bw-semibold);
  }
  .msg.user .who {
    color: var(--bw-working);
  }
  .msg.error .who {
    color: var(--bw-failed);
  }
  .text {
    white-space: pre-wrap;
  }
  .cut {
    margin-top: var(--bw-space-2);
    color: var(--bw-muted);
    font-size: var(--bw-text-xs);
    font-style: italic;
  }
  .notes {
    margin: 0 0 var(--bw-space-3);
    padding: 0 0 0 var(--bw-space-4);
    color: var(--bw-muted);
    font-size: var(--bw-text-s);
  }
  .other {
    margin: 0 0 var(--bw-space-3);
    padding: var(--bw-space-3) var(--bw-space-4);
    border: var(--bw-edge) dashed var(--bw-line);
    border-radius: var(--bw-radius-l);
  }
  .other p {
    color: var(--bw-muted);
    font-size: var(--bw-text-s);
  }

  pre {
    margin: var(--bw-space-2) 0;
    padding: var(--bw-space-3) var(--bw-space-4);
    overflow-x: auto;
    background: var(--bw-sunk);
    border-radius: var(--bw-radius-m);
    font-family: var(--bw-mono);
    font-size: 0.8125rem;
    line-height: var(--bw-leading);
    white-space: pre;
    overflow-wrap: normal;
  }
  .other pre,
  pre.output {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  /* The agent's words, from Markdown. */
  .md > :first-child { margin-top: 0; }
  .md > :last-child { margin-bottom: 0; }
  .md p,
  .md ul,
  .md ol,
  .md blockquote,
  .md table {
    margin: 0 0 0.6rem;
  }
  .md ul,
  .md ol {
    padding-left: 1.4rem;
  }
  .md h1,
  .md h2,
  .md h3,
  .md h4,
  .md h5,
  .md h6 {
    margin: 0.9rem 0 0.4rem;
    font-size: var(--bw-text-m);
    font-weight: var(--bw-bold);
    line-height: 1.3;
  }
  .md h1,
  .md h2 { font-size: var(--bw-text-l); }
  .md strong { font-weight: var(--bw-bold); }
  .md code {
    padding: 0.05rem 0.3rem;
    background: var(--bw-sunk);
    border-radius: var(--bw-radius-s);
    font-family: var(--bw-mono);
    font-size: 0.875em;
  }
  .md pre code {
    padding: 0;
    background: none;
    font-size: inherit;
  }
  .md blockquote {
    padding-left: var(--bw-space-3);
    border-left: var(--bw-bar) solid var(--bw-line);
    color: var(--bw-muted);
  }
  .md table {
    display: block;
    overflow-x: auto;
    border-collapse: collapse;
  }
  .md th,
  .md td {
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--bw-line);
    text-align: left;
  }
  .md hr {
    border: 0;
    border-top: var(--bw-edge) solid var(--bw-line);
  }
  .md .link-text {
    text-decoration: underline dotted;
  }

  /* Highlighted code: highlight.js's class names, the board's colours. */
  .hljs-comment,
  .hljs-quote { color: var(--bw-muted); font-style: italic; }
  .hljs-keyword,
  .hljs-selector-tag,
  .hljs-built_in,
  .hljs-type { color: var(--bw-waiting); }
  .hljs-string,
  .hljs-regexp,
  .hljs-addition { color: var(--bw-done); }
  .hljs-number,
  .hljs-literal,
  .hljs-symbol { color: var(--bw-needs-you); }
  .hljs-title,
  .hljs-section,
  .hljs-attr,
  .hljs-attribute,
  .hljs-name { color: var(--bw-working); }
  .hljs-deletion { color: var(--bw-failed); }
  .hljs-meta { color: var(--bw-muted); }

  @media (max-width: 47.99rem) {
    :host {
      padding: var(--bw-space-4) var(--bw-space-3) var(--bw-space-8);
    }
    .head {
      padding: var(--bw-space-3) var(--bw-space-4);
    }
  }
`;

@customElement('bw-detail')
export class BwDetail extends LitElement {
  static styles = [visuallyHidden, stateStyles, noticeStyles, badgeStyles, detailStyles];

  @property({ attribute: false }) detail: CardDetail | null = null;
  @property({ attribute: false }) reviewCard?: Card;
  @property({ attribute: false }) state: LiveState = 'fresh';
  /** When the view was last known current, epoch milliseconds. */
  @property({ type: Number }) asOf = 0;
  /** The board's own warnings, from the feed. */
  @property({ attribute: false }) boardWarnings: Warning[] = [];
  /** True while the earlier page is being read. */
  @property({ type: Boolean }) loadingEarlier = false;
  /** The board's address, with the session filter the card's link carried (issue #81). */
  @property({ attribute: false }) back = '/';

  /** The message the reader was looking at before this update, and where its top was. */
  private reading: { id: string; top: number } | null = null;

  private askEarlier(): void {
    this.dispatchEvent(new CustomEvent('bw-earlier', { bubbles: true, composed: true }));
  }

  /**
   * The first message still in view, when the reader has scrolled down from
   * the newest one: the top of the newest message is above the window. When
   * the newest is in view, a new one goes in above it and pushes it down,
   * where the reader sees it come.
   */
  private readingNow(): { id: string; top: number } | null {
    const items = this.renderRoot.querySelectorAll<HTMLElement>('ol.messages > li');
    if (items.length === 0 || items[0]!.getBoundingClientRect().top >= 0) return null;
    for (const li of items) {
      const box = li.getBoundingClientRect();
      if (box.bottom > 0 && li.dataset.id !== undefined) return { id: li.dataset.id, top: box.top };
    }
    return null;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (isServer || !this.hasUpdated || !changed.has('detail')) return;
    this.reading = this.readingNow();
  }

  protected updated(): void {
    const was = this.reading;
    this.reading = null;
    if (!was) return;
    const li = [...this.renderRoot.querySelectorAll<HTMLElement>('ol.messages > li')].find((el) => el.dataset.id === was.id);
    if (!li) return;
    const moved = li.getBoundingClientRect().top - was.top;
    if (moved !== 0) window.scrollBy({ top: moved, behavior: 'instant' });
  }

  private message(m: DetailMessage, harness: string | null) {
    const roost = roostText(m);
    return html`<li class="msg ${m.role}" data-id=${m.id}>
      <p class="who">
        <span>${whoText(m, harness)}</span>${m.at !== null ? html`<span>${clockText(m.at * 1000)}</span>` : nothing}${m.midTurn
          ? html`<span>taken while a turn ran</span>`
          : nothing}${roost ? html`<span>${roost}</span>` : nothing}
      </p>
      ${m.html !== null
        ? html`<div class="md sensitive">${unsafeHTML(m.html)}</div>`
        : html`<div class="text sensitive">${m.text}</div>`}
      ${m.output !== undefined && m.output !== '' ? html`<pre class="output sensitive">${m.output}</pre>` : nothing}
      ${m.truncated ? html`<p class="cut">Cut at 100,000 characters.</p>` : nothing}
    </li>`;
  }

  render() {
    const d = this.detail;
    if (!d) return nothing;
    const live = this.reviewCard;
    const card = live && d.card ? { ...d.card, branch: live.branch, review: live.review } : d.card;
    const warnings = [...this.boardWarnings, ...d.warnings];
    const reason = card ? reasonText(card) : null;
    const status = STATUS_LINE[d.status];
    return html`
      <header class="top">
        <a href=${this.back}>Back to the board</a>
        <p class="live" data-state=${this.state}>${liveText(this.state, this.asOf)}</p>
      </header>
      ${this.state === 'dropped'
        ? html`<p class="dropped" role="alert">
            Live updates stopped at ${clockText(this.asOf)}. The conversation below is from then.
          </p>`
        : nothing}
      ${warnings.length
        ? html`<ul class="warnings" aria-label="Warnings">
            ${warnings.map((w) => html`<li data-code=${w.code}>${w.text}</li>`)}
          </ul>`
        : nothing}
      <section class="head" aria-label="Card" data-chip=${card?.chip ?? 'unknown'} ?data-lit=${card?.column === 'attention'}>
        <div class="title">
          ${card ? harnessBadge(card.harness) : nothing}
          <h1 class="sensitive">${card ? nameText(card) : d.key}</h1>
          ${card ? html`<span class="chip">${CHIP_LABEL[card.chip] ?? card.chip}</span>` : nothing}
        </div>
        ${reason ? html`<p class="reason sensitive">${reason}</p>` : nothing}
        ${card
          ? html`<p class="where">
                <span>${harnessText(card.harness)}</span><span class="sensitive">${projectText(card.project)}</span>${card.branch
                  ? html`<span class="sensitive">${card.branch}</span>`
                  : nothing}${card.turn !== null ? html`<span>turn ${card.turn}</span>` : nothing}
              </p>
              <p class="dir sensitive">${dirText(card.dir)}</p>
              ${reviewLine(card, Date.now())}`
          : nothing}
        ${status ? html`<p class="status">${status}</p>` : nothing}
      </section>
      <section class="conversation" aria-label="Conversation">
        ${d.notes.length ? html`<ul class="notes">${d.notes.map((n) => html`<li>${n}</li>`)}</ul>` : nothing}
        ${d.messages.length
          ? html`<ol class="messages" aria-label="Messages">
              ${repeat(
                [...d.messages].reverse(),
                (m) => m.id,
                (m) => this.message(m, card?.harness ?? null),
              )}
            </ol>`
          : nothing}
        ${
          // Below the list, never above it: an earlier turn's reply, shown
          // whole while the next turn runs, would push the newest message
          // out of view (review of #96).
          d.other
            ? html`<section class="other" aria-label=${d.other.kind === 'screen' ? 'Screen' : 'Earlier reply'}>
                <p>${otherLabel(d.other)}</p>
                <pre class="sensitive">${d.other.text}</pre>
              </section>`
            : nothing
        }
        ${d.before !== null
          ? html`<p class="earlier">
              <button type="button" ?disabled=${this.loadingEarlier} @click=${() => this.askEarlier()}>
                ${this.loadingEarlier ? 'Reading earlier messages…' : 'Show earlier messages'}
              </button>
            </p>`
          : nothing}
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'bw-detail': BwDetail;
  }
}
