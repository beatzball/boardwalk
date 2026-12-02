/**
 * The card detail (issue #8): the card's name and state, then its whole
 * conversation, oldest first, with a button for the messages before the
 * newest page.
 *
 * Read-only: nothing here acts on an agent. The agent's words arrive as HTML
 * the server rendered from Markdown with raw HTML escaped
 * (server/board/markdown.ts), and only those go in through `unsafeHTML`.
 * Everything else, prompts, commands, errors, roost's screen and stale
 * replies included, is bound as text. Every element that shows what a chat
 * says or where it runs carries the `sensitive` class (card spec, "Words
 * used here").
 *
 * The styles are plain and all in this file, so a restyle has one place to
 * change. Colours come from components/tokens.ts.
 */
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import type { Warning } from '../board/card.js';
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
import { visuallyHidden } from './tokens.js';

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
    padding: 0.9rem 1rem 3rem;
    font-size: 0.9375rem;
    line-height: 1.5;
  }
  p { margin: 0; }
  a { color: var(--bw-focus); }

  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.25rem 1.25rem;
    margin-bottom: 0.9rem;
    font-size: 0.875rem;
  }
  .live {
    margin-left: auto;
    color: var(--bw-muted);
    font-variant-numeric: tabular-nums;
  }

  .dropped,
  .warnings li {
    margin: 0 0 0.6rem;
    padding: 0.55rem 0.8rem;
    border-radius: 6px;
    font-size: 0.875rem;
  }
  .dropped {
    background: var(--bw-drop-bg);
    color: var(--bw-drop-ink);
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

  .head {
    margin-bottom: 1.25rem;
    padding: 0.75rem 0.9rem;
    background: var(--bw-surface);
    border: 1px solid var(--bw-line);
    border-radius: 6px;
  }
  .title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.25rem 0.6rem;
  }
  h1 {
    margin: 0;
    font-size: 1.125rem;
    line-height: 1.3;
  }
  .chip {
    padding: 0.05rem 0.45rem;
    border-radius: 999px;
    background: var(--bw-quiet-bg);
    color: var(--bw-quiet);
    font-size: 0.75rem;
    font-weight: 600;
  }
  .reason,
  .where,
  .dir,
  .status {
    margin-top: 0.3rem;
    color: var(--bw-muted);
    font-size: 0.8125rem;
  }
  .dir {
    font-family: var(--bw-mono);
    font-size: 0.75rem;
  }
  .where span + span::before {
    content: ' · ';
  }

  .earlier {
    margin: 0 0 0.75rem;
  }
  button {
    font: inherit;
    font-size: 0.8125rem;
    padding: 0.3rem 0.7rem;
    border: 1px solid var(--bw-line);
    border-radius: 6px;
    background: var(--bw-surface);
    color: var(--bw-ink);
    cursor: pointer;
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
    margin: 0 0 0.75rem;
    padding: 0.6rem 0.8rem;
    background: var(--bw-surface);
    border: 1px solid var(--bw-line);
    border-radius: 6px;
    overflow-wrap: anywhere;
  }
  .msg.user {
    border-left: 4px solid var(--bw-working);
  }
  .msg.error {
    border-left: 4px solid var(--bw-failed);
  }
  .who {
    margin-bottom: 0.3rem;
    color: var(--bw-muted);
    font-size: 0.75rem;
  }
  .who span + span::before {
    content: ' · ';
  }
  .text {
    white-space: pre-wrap;
  }
  .cut {
    margin-top: 0.4rem;
    color: var(--bw-muted);
    font-size: 0.75rem;
    font-style: italic;
  }
  .notes {
    margin: 0 0 0.75rem;
    padding: 0 0 0 1rem;
    color: var(--bw-muted);
    font-size: 0.8125rem;
  }
  .other {
    margin: 0 0 0.75rem;
    padding: 0.6rem 0.8rem;
    border: 1px dashed var(--bw-line);
    border-radius: 6px;
  }
  .other p {
    color: var(--bw-muted);
    font-size: 0.8125rem;
  }

  pre {
    margin: 0.5rem 0;
    padding: 0.6rem 0.75rem;
    overflow-x: auto;
    background: var(--bw-column);
    border-radius: 4px;
    font-family: var(--bw-mono);
    font-size: 0.8125rem;
    line-height: 1.45;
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
    font-size: 1rem;
    line-height: 1.3;
  }
  .md h1,
  .md h2 { font-size: 1.0625rem; }
  .md code {
    padding: 0.05rem 0.25rem;
    background: var(--bw-column);
    border-radius: 3px;
    font-family: var(--bw-mono);
    font-size: 0.875em;
  }
  .md pre code {
    padding: 0;
    background: none;
    font-size: inherit;
  }
  .md blockquote {
    padding-left: 0.75rem;
    border-left: 3px solid var(--bw-line);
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
    border-top: 1px solid var(--bw-line);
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
      padding: 0.75rem 0.6rem 2rem;
    }
  }
`;

@customElement('bw-detail')
export class BwDetail extends LitElement {
  static styles = [visuallyHidden, detailStyles];

  @property({ attribute: false }) detail: CardDetail | null = null;
  @property({ attribute: false }) state: LiveState = 'fresh';
  /** When the view was last known current, epoch milliseconds. */
  @property({ type: Number }) asOf = 0;
  /** The board's own warnings, from the feed. */
  @property({ attribute: false }) boardWarnings: Warning[] = [];
  /** True while the earlier page is being read. */
  @property({ type: Boolean }) loadingEarlier = false;

  private askEarlier(): void {
    this.dispatchEvent(new CustomEvent('bw-earlier', { bubbles: true, composed: true }));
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
    const card = d.card;
    const warnings = [...this.boardWarnings, ...d.warnings];
    const reason = card ? reasonText(card) : null;
    const status = STATUS_LINE[d.status];
    return html`
      <header class="top">
        <a href="/">Back to the board</a>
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
      <section class="head" aria-label="Card">
        <div class="title">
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
              <p class="dir sensitive">${dirText(card.dir)}</p>`
          : nothing}
        ${status ? html`<p class="status">${status}</p>` : nothing}
      </section>
      <section class="conversation" aria-label="Conversation">
        ${d.before !== null
          ? html`<p class="earlier">
              <button type="button" ?disabled=${this.loadingEarlier} @click=${() => this.askEarlier()}>
                ${this.loadingEarlier ? 'Reading earlier messages…' : 'Show earlier messages'}
              </button>
            </p>`
          : nothing}
        ${d.messages.length
          ? html`<ol class="messages" aria-label="Messages">
              ${d.messages.map((m) => this.message(m, card?.harness ?? null))}
            </ol>`
          : nothing}
        ${d.other
          ? html`<section class="other" aria-label=${d.other.kind === 'screen' ? 'Screen' : 'Earlier reply'}>
              <p>${otherLabel(d.other)}</p>
              <pre class="sensitive">${d.other.text}</pre>
            </section>`
          : nothing}
        ${d.notes.length ? html`<ul class="notes">${d.notes.map((n) => html`<li>${n}</li>`)}</ul>` : nothing}
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'bw-detail': BwDetail;
  }
}
