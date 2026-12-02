/**
 * One agent on the board (card spec, sections 5 and 10).
 *
 * Read-only: nothing here acts on an agent; the name links to the card's
 * detail page (issue #8). Every value is bound as text, so
 * chat text can never become markup. Every element that shows what a chat
 * says or where it runs carries the `sensitive` class, for the blur switch a
 * later phase adds: the name (a chat title or a folder), the reason (a
 * dialog's question, a reply's question, an error), the directory, project
 * and branch, the prompt and the reply.
 */
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Card } from '../board/card.js';
import { detailPath } from '../board/detail.js';
import {
  CHECKS_TEXT,
  CHIP_LABEL,
  OUTSIDE_LINE,
  ageText,
  backgroundText,
  contextView,
  dirText,
  harnessText,
  nameText,
  projectText,
  promptText,
  reasonText,
  replyText,
  reviewView,
  subagentsText,
} from '../board/display.js';
import { visuallyHidden } from './tokens.js';

const CHECK_MARK = { pass: '✓', fail: '✕', pending: '•' } as const;

@customElement('bw-card')
export class BwCard extends LitElement {
  static styles = [
    visuallyHidden,
    css`
      :host {
        display: block;
        --chip: var(--bw-quiet);
        --chip-bg: var(--bw-quiet-bg);
      }
      :host([chip='needs-you']) { --chip: var(--bw-needs-you); --chip-bg: var(--bw-needs-you-bg); }
      :host([chip='failed']) { --chip: var(--bw-failed); --chip-bg: var(--bw-failed-bg); }
      :host([chip='working']),
      :host([chip='background']) { --chip: var(--bw-working); --chip-bg: var(--bw-working-bg); }
      :host([chip='waiting']) { --chip: var(--bw-waiting); --chip-bg: var(--bw-waiting-bg); }
      :host([chip='done']) { --chip: var(--bw-done); --chip-bg: var(--bw-done-bg); }

      article {
        background: var(--bw-surface);
        border: 1px solid var(--bw-line);
        border-left: 4px solid var(--chip);
        border-radius: 3px 6px 6px 3px;
        padding: 0.6rem 0.75rem 0.65rem;
        font-size: 0.8125rem;
        line-height: 1.45;
        overflow-wrap: anywhere;
      }
      article.outside {
        border-style: dashed;
        border-left-style: solid;
        opacity: 0.72;
      }
      p { margin: 0; }

      header {
        display: flex;
        align-items: baseline;
        gap: 0.5rem;
      }
      h3 {
        flex: 1;
        margin: 0;
        font-size: 0.9375rem;
        font-weight: 650;
        line-height: 1.3;
      }
      /* The name opens the card's detail (issue #8). */
      h3 a {
        color: inherit;
        text-decoration: none;
      }
      h3 a:hover,
      h3 a:focus-visible {
        text-decoration: underline;
      }
      .unread {
        display: inline-block;
        width: 0.5rem;
        height: 0.5rem;
        margin-right: 0.35rem;
        border-radius: 50%;
        background: var(--chip);
        vertical-align: 0.1em;
      }
      .chip {
        flex: none;
        padding: 0.05rem 0.45rem;
        border-radius: 999px;
        background: var(--chip-bg);
        color: var(--chip);
        font-size: 0.75rem;
        font-weight: 600;
        white-space: nowrap;
      }

      .reason {
        margin-top: 0.35rem;
        color: var(--chip);
        font-weight: 550;
      }
      :host([chip='idle']) .reason,
      :host([chip='unknown']) .reason,
      :host([chip='interrupted']) .reason,
      :host([chip='done']) .reason {
        color: var(--bw-muted);
        font-weight: 450;
      }

      .where {
        display: flex;
        flex-wrap: wrap;
        gap: 0.15rem 0.75rem;
        margin-top: 0.4rem;
        color: var(--bw-muted);
      }
      .dir {
        margin-top: 0.1rem;
        color: var(--bw-muted);
        font-family: var(--bw-mono);
        font-size: 0.75rem;
      }

      dl { margin: 0.5rem 0 0; }
      .field { margin: 0 0 0.35rem; }
      dt {
        color: var(--bw-muted);
        font-size: 0.75rem;
      }
      dd {
        margin: 0;
        white-space: pre-wrap;
      }
      /* A field with nothing in it says why on one line, so an idle card
         stays short. */
      .field.unknown {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 0 0.4rem;
        margin-bottom: 0.15rem;
      }
      .field.unknown dd {
        color: var(--bw-muted);
        font-size: 0.75rem;
        font-style: italic;
      }
      .prompt {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        overflow: hidden;
      }
      /* The end of the reply is what matters (it is where a question is), so
         the box keeps its last lines and fades out the top. */
      .reply {
        display: flex;
        flex-direction: column;
        justify-content: flex-end;
        max-height: calc(1.45em * 4);
        overflow: hidden;
      }
      .reply.long {
        mask-image: linear-gradient(to bottom, transparent 0, #000 1.45em);
      }

      .context {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin-top: 0.25rem;
        color: var(--bw-muted);
        font-size: 0.75rem;
      }
      .bar {
        flex: 1;
        height: 4px;
        border-radius: 2px;
        background: var(--bw-line);
        overflow: hidden;
      }
      .bar > span {
        display: block;
        height: 100%;
        background: var(--bw-working);
      }
      .bar.high > span { background: var(--bw-needs-you); }

      .facts,
      .review {
        display: flex;
        flex-wrap: wrap;
        gap: 0.15rem 0.75rem;
        margin-top: 0.4rem;
        color: var(--bw-muted);
        font-size: 0.75rem;
      }
      .review { color: var(--bw-ink); }
      .added { color: var(--bw-done); }
      .removed { color: var(--bw-failed); }
      .check-pass { color: var(--bw-done); }
      .check-fail { color: var(--bw-failed); }
      .check-pending { color: var(--bw-needs-you); }

      ul.notes {
        margin: 0.45rem 0 0;
        padding: 0 0 0 1rem;
        color: var(--bw-muted);
        font-size: 0.75rem;
      }
      .outside-line {
        margin-top: 0.4rem;
        color: var(--bw-muted);
        font-size: 0.75rem;
      }
    `,
  ];

  @property({ attribute: false }) card: Card | null = null;
  /** The clock for ages, epoch milliseconds. */
  @property({ type: Number }) now = 0;
  /** Mirrors the card's chip, so the stylesheet can colour by it. */
  @property({ reflect: true }) chip = '';

  protected willUpdate(): void {
    this.chip = this.card?.chip ?? '';
  }

  render() {
    const card = this.card;
    if (!card) return nothing;
    const reason = reasonText(card);
    const context = contextView(card.context);
    const review = reviewView(card.review);
    const facts = [
      card.since !== null ? ageText(card.since, this.now) : null,
      card.turn !== null ? `turn ${card.turn}` : null,
      subagentsText(card.subagents),
      card.chip === 'background' ? null : backgroundText(card.background),
    ].filter((f): f is string => f !== null);
    const reply = replyText(card);

    return html`
      <article class=${card.origin === 'outside' ? 'outside' : ''} aria-labelledby="name">
        <header>
          <h3 id="name">
            ${card.unread ? html`<span class="unread" aria-hidden="true"></span><span class="vh">Unread: </span>` : nothing}<a
              class="sensitive"
              href=${detailPath(card.key)}
              >${nameText(card)}</a
            >
          </h3>
          <span class="chip">${CHIP_LABEL[card.chip] ?? card.chip}</span>
        </header>
        ${reason ? html`<p class="reason sensitive">${reason}</p>` : nothing}
        <p class="where">
          <span>${harnessText(card.harness)}</span>
          <span class="sensitive">${projectText(card.project)}</span>
          ${card.branch ? html`<span class="sensitive">${card.branch}</span>` : nothing}
        </p>
        <p class="dir sensitive">${dirText(card.dir)}</p>
        <dl>
          <div class=${card.prompt ? 'field' : 'field unknown'}>
            <dt>Last prompt</dt>
            <dd class="prompt sensitive">${promptText(card)}</dd>
          </div>
          <div class=${card.reply ? 'field' : 'field unknown'}>
            <dt>End of last reply</dt>
            <dd class="reply sensitive ${card.reply && reply.length > 160 ? 'long' : ''}"><span>${reply}</span></dd>
          </div>
        </dl>
        ${context
          ? html`<div class="context">
              ${context.fraction !== null
                ? html`<span class="bar ${context.fraction >= 0.8 ? 'high' : ''}" aria-hidden="true"
                    ><span style="width: ${Math.round(context.fraction * 100)}%"></span
                  ></span>`
                : nothing}
              <span>Context ${context.text}</span>
            </div>`
          : nothing}
        ${facts.length ? html`<p class="facts">${facts.map((f) => html`<span>${f}</span>`)}</p>` : nothing}
        ${review
          ? html`<p class="review">
              ${review.pr
                ? html`<span
                    >${review.pr.text} ${review.pr.draft ? 'draft' : 'open'}${review.pr.checks
                      ? html` <span class="check-${review.pr.checks}" title=${CHECKS_TEXT[review.pr.checks]}
                            >${CHECK_MARK[review.pr.checks]}</span
                          ><span class="vh">${CHECKS_TEXT[review.pr.checks]}</span>`
                      : nothing}</span
                  >`
                : nothing}
              ${review.size
                ? html`<span
                    ><span class="added">+${card.review!.added}</span>
                    <span class="removed">−${card.review!.removed}</span></span
                  >`
                : nothing}
              ${review.dirty ? html`<span title="uncommitted changes">● uncommitted</span>` : nothing}
              ${review.aheadBehind ? html`<span>${review.aheadBehind}</span>` : nothing}
            </p>`
          : nothing}
        ${card.notes.length ? html`<ul class="notes">${card.notes.map((n) => html`<li>${n}</li>`)}</ul>` : nothing}
        ${card.origin === 'outside' ? html`<p class="outside-line">${OUTSIDE_LINE}</p>` : nothing}
      </article>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'bw-card': BwCard;
  }
}
