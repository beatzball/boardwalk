/**
 * One agent on the board (card spec, sections 5 and 10): a template that its
 * column draws in the column's own shadow root, and the one stylesheet every
 * card shares.
 *
 * Why a template, not an element of its own: a declarative shadow root
 * cannot share a stylesheet, so a card element repeated the whole card
 * stylesheet in the server's HTML once per card, 530 KB at 60 cards (#55).
 * Drawn inside the column, the cards share the column's one copy.
 *
 * Read-only: nothing here acts on an agent; the name links to the card's
 * detail page (issue #8). Every value is bound as text, so chat text can
 * never become markup. Every element that shows what a chat says or where it
 * runs carries the `sensitive` class, for the blur switch a later phase adds:
 * the name (a chat title or a folder), the reason (a dialog's question, a
 * reply's question, an error), the directory, project and branch, the prompt
 * and the reply.
 */
import { needsYou } from '../board/sessions.js';
import { css, html, nothing, type TemplateResult } from 'lit';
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
import { harnessBadge } from './tokens.js';

const CHECK_MARK = { pass: '✓', fail: '✕', pending: '•' } as const;

/**
 * The id of a card's name, which names its article. Cards share one shadow
 * root now, so the id carries the key (unique on a board) to stay unique,
 * with anything an id may not hold replaced.
 */
function nameId(key: string): string {
  return `name-${key.replace(/[^\w:.-]/g, '_')}`;
}

export function reviewLine(card: Card, now: number) {
  if (!card.review) return nothing;
  const review = reviewView(card.review);
  const age = ageText(card.review.at, now);
  if (!review) return age === 'just now' ? nothing : html`<p class="review">Checked ${age}</p>`;
  return html`<p class="review">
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
          ><span class="added">+${card.review.added}</span>
          <span class="removed">−${card.review.removed}</span></span
        >`
      : nothing}
    ${review.dirty ? html`<span title="uncommitted changes">● uncommitted</span>` : nothing}
    ${review.aheadBehind ? html`<span>${review.aheadBehind}</span>` : nothing}
    ${age !== 'just now' ? html`<span>Checked ${age}</span>` : nothing}
  </p>`;
}

/**
 * A card, at the clock `now` (epoch milliseconds). `data-chip` colours it by
 * its state (components/tokens.ts, stateStyles); `data-lit` marks a card in
 * ATTENTION, which is drawn in its state's colour. A failed card elsewhere,
 * such as one that ended unexpectedly in DONE, is history and stays quiet.
 * `search` is the board's session filter as a query, which the name's link
 * carries to the card's page and back (issue #81).
 */
export function cardView(card: Card, now: number, search = ''): TemplateResult {
  const reason = reasonText(card);
  const context = contextView(card.context);

  const facts = [
    card.since !== null ? ageText(card.since, now) : null,
    card.turn !== null ? `turn ${card.turn}` : null,
    subagentsText(card.subagents),
    card.chip === 'background' ? null : backgroundText(card.background),
  ].filter((f): f is string => f !== null);
  const reply = replyText(card);
  const id = nameId(card.key);

  return html`
    <article class=${card.origin === 'outside' ? 'card outside' : 'card'} aria-labelledby=${id} data-chip=${card.chip} ?data-needs=${needsYou(card)} ?data-lit=${card.column === 'attention'}>
      <header>
        ${harnessBadge(card.harness)}
        <h3 id=${id}>
          ${card.unread ? html`<span class="unread" aria-hidden="true"></span>` : nothing}<a
            class="sensitive"
            aria-description=${card.unread ? 'Unread' : nothing}
            href=${`${detailPath(card.key)}${search}`}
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
      ${reviewLine(card, now)}
      ${card.notes.length ? html`<ul class="notes">${card.notes.map((n) => html`<li>${n}</li>`)}</ul>` : nothing}
      ${card.origin === 'outside' ? html`<p class="outside-line">${OUTSIDE_LINE}</p>` : nothing}
    </article>
  `;
}

/**
 * Every card's look, once per column. It reads the state colours that
 * stateStyles (components/tokens.ts) sets from `data-chip` and `data-lit`.
 */
export const cardStyles = css`
  .card {
    padding: var(--bw-space-3) var(--bw-space-4) 0.85rem;
    border: var(--bw-edge) solid var(--bw-line);
    border-radius: var(--bw-radius-l);
    background: var(--fill);
    color: var(--ink);
    font-size: var(--bw-text-s);
    overflow-wrap: anywhere;
  }
  /* A reply that asks you something: outlined in the state's colour. */
  .card[data-chip='waiting'] {
    border-color: var(--bw-waiting);
  }
  /* Lit: the whole card is its state's colour, and it stands off the page.
     It settles in once as it arrives, so a card that newly needs you is
     seen; reduced motion makes that instant (tokens.ts). */
  .card[data-lit] {
    border-color: var(--fill);
    box-shadow: var(--bw-raise);
    animation: settle var(--bw-settle) var(--bw-ease) 1;
  }
  @keyframes settle {
    from {
      transform: scale(0.97);
      box-shadow: 0 0 0 0.5rem color-mix(in srgb, var(--fill) 45%, transparent);
    }
  }
  /* Narrower cards in a row of five that only just fits (bw-board.ts). */
  @media (min-width: 64rem) and (max-width: 79.99rem) {
    .card {
      padding-left: var(--bw-space-3);
      padding-right: var(--bw-space-3);
    }
  }
  /* A session outside roost: drawn, but plainly not one the board can reach. */
  .card.outside {
    --ink: var(--bw-muted);
    border-style: dashed;
    background: transparent;
  }
  /* No weight of its own (:where), so each line's own margin wins. */
  :where(.card) p { margin: 0; }

  .card header {
    display: flex;
    align-items: baseline;
    gap: var(--bw-space-2);
  }
  /* An outside session keeps its greyed look, badge too. Grey keeps the
     colour's lightness, so the monogram keeps its contrast. */
  .card.outside .badge {
    filter: grayscale(1);
  }
  .card h3 {
    flex: 1;
    margin: 0;
    font-size: var(--bw-text-l);
    font-weight: var(--bw-bold);
    letter-spacing: -0.01em;
    line-height: 1.25;
  }
  /* The name opens the card's detail (issue #8). */
  .card h3 a {
    color: inherit;
    text-decoration: none;
  }
  .card h3 a:hover {
    text-decoration: underline;
    text-decoration-thickness: 2px;
    text-underline-offset: 3px;
  }
  .unread {
    display: inline-block;
    width: 0.55rem;
    height: 0.55rem;
    margin-right: 0.4rem;
    border-radius: 50%;
    background: currentColor;
    vertical-align: 0.1em;
  }

  .reason {
    margin-top: 0.35rem;
    color: var(--reason);
    font-weight: var(--bw-bold);
  }
  .card[data-chip='idle'] .reason,
  .card[data-chip='unknown'] .reason,
  .card[data-chip='interrupted'] .reason,
  .card[data-chip='done'] .reason {
    color: var(--muted);
    font-weight: var(--bw-medium);
  }

  .where {
    display: flex;
    flex-wrap: wrap;
    gap: 0.1rem var(--bw-space-3);
    margin-top: 0.45rem;
    color: var(--muted);
    font-weight: var(--bw-medium);
  }
  .dir {
    color: var(--muted);
    font-family: var(--bw-mono);
    font-size: var(--bw-text-xs);
  }

  .card dl { margin: 0.55rem 0 0; }
  .field { margin: 0 0 0.4rem; }
  .card dt {
    color: var(--muted);
    font-size: var(--bw-text-xs);
    font-weight: var(--bw-semibold);
  }
  .card dd {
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
    color: var(--muted);
    font-size: var(--bw-text-xs);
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
    max-height: calc(var(--bw-leading) * 1em * 4);
    overflow: hidden;
  }
  .reply.long {
    mask-image: linear-gradient(to bottom, transparent 0, #000 calc(var(--bw-leading) * 1em));
  }

  .context {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin-top: 0.4rem;
    color: var(--muted);
    font-size: var(--bw-text-xs);
    font-weight: var(--bw-medium);
  }
  .bar {
    flex: 1;
    height: 6px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--ink) 14%, transparent);
    overflow: hidden;
  }
  .bar > span {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--ink);
  }
  /* Nearly full: red on a quiet card; a lit card has one colour already. */
  .card:not([data-lit]) .bar.high > span { background: var(--bw-failed); }

  .facts,
  .review {
    display: flex;
    flex-wrap: wrap;
    gap: 0.15rem var(--bw-space-3);
    margin-top: var(--bw-space-2);
    color: var(--muted);
    font-size: var(--bw-text-xs);
    font-weight: var(--bw-medium);
    font-variant-numeric: tabular-nums;
  }
  .review {
    color: var(--ink);
    font-weight: var(--bw-semibold);
  }
  .added,
  .check-pass { color: var(--bw-done); }
  .removed,
  .check-fail { color: var(--bw-failed); }
  .check-pending { color: var(--bw-needs-you); }

  ul.notes {
    margin: 0.45rem 0 0;
    padding: 0 0 0 var(--bw-space-4);
    color: var(--muted);
    font-size: var(--bw-text-xs);
  }
  .outside-line {
    margin-top: 0.45rem;
    color: var(--muted);
    font-size: var(--bw-text-xs);
  }
`;
