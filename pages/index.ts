import { css, html, isServer } from 'lit';
import { customElement } from 'lit/decorators.js';
import { definePageData } from '@beatzball/litro';
import { LitroPage, pageReset } from '@beatzball/litro/runtime';
import type { PageBoard } from '../board/card.js';
import { decodePageBoard, loadPageBoard } from '../board/page-board.js';
import type { BoardView } from '../board/feed-client.js';
import { joinFeed, type Membership } from '../board/feed-browser.js';
import { tokens } from '../components/tokens.js';
import '../components/bw-board.js';

/**
 * The home page: the board, rendered on the server from the board server's
 * model so the first paint is the real board, then kept live by the feed
 * (issue #7; card spec, sections 9 and 10).
 */
export const pageData = definePageData(async (event) => ({
  ...(await loadPageBoard(event)),
  seoTitle: 'boardwalk',
  seoHead: PAGE_HEAD,
}));

/**
 * The page outside the board's shadow root: no margin round the board, and
 * the board's own background under it (the same two colours as --bw-bg in
 * components/tokens.ts), so a page longer than the board is not white.
 * `color-scheme` lets the browser draw its own parts dark too.
 */
const PAGE_HEAD =
  '<meta name="color-scheme" content="light dark" />' +
  '<style>html,body{margin:0;background:#e7ecea}' +
  '@media (prefers-color-scheme:dark){html,body{background:#11191c}}</style>';

const NO_BOARD: PageBoard = {
  model: '',
  at: 0,
  cards: [],
  warnings: [{ code: 'read-failed', text: 'This page arrived without its board. Reload the page.' }],
};

function viewOf(board: PageBoard): BoardView {
  return {
    model: board.model,
    cards: board.cards,
    warnings: board.warnings,
    state: 'fresh',
    asOf: board.at,
    retryAt: null,
    // The server's time, so the server's render and the browser's first
    // render say the same ages. The feed moves the clock on from there.
    now: board.at,
  };
}

@customElement('page-home')
export class HomePage extends LitroPage {
  static styles = [
    pageReset,
    tokens,
    css`
      :host {
        display: block;
        min-height: 100vh;
        background: var(--bw-bg);
      }
    `,
  ];

  private membership: Membership | null = null;
  private decodedFrom: unknown = undefined;
  private decoded: PageBoard = NO_BOARD;

  /** The board in the page data, decoded once per value. */
  private board(): PageBoard {
    if (this.serverData !== this.decodedFrom) {
      this.decodedFrom = this.serverData;
      this.decoded = decodePageBoard(this.serverData) ?? NO_BOARD;
    }
    return this.decoded;
  }

  connectedCallback(): void {
    // LitroPage reads the page data here, so the feed starts from it.
    super.connectedCallback();
    if (isServer) return;
    this.membership = joinFeed(this.board(), () => this.requestUpdate());
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.membership?.leave();
    this.membership = null;
  }

  /** The tab's title says how many agents need you, so a background tab still tells you. */
  protected updated(): void {
    if (isServer || !this.membership) return;
    const need = this.membership.feed.view.cards.filter((c) => c.column === 'attention' || c.column === 'waiting').length;
    const title = need ? `(${need}) boardwalk` : 'boardwalk';
    if (document.title !== title) document.title = title;
  }

  render() {
    const view = this.membership?.feed.view ?? viewOf(this.board());
    return html`<bw-board .view=${view} data-model=${view.model}></bw-board>`;
  }
}

export default HomePage;
