import { css, html, isServer } from 'lit';
import { customElement } from 'lit/decorators.js';
import { definePageData } from '@beatzball/litro';
import { LitroPage, pageReset } from '@beatzball/litro/runtime';
import type { PageBoard } from '../board/card.js';
import { decodePageBoard, loadPageBoard } from '../board/page-board.js';
import type { BoardView } from '../board/feed-client.js';
import { markRead } from '../server/board/read.server.js';
import { joinFeed, type Membership } from '../board/feed-browser.js';
import {
  FILTER_STORAGE_KEY,
  NO_FILTER,
  filterFromSearch,
  filterFromStorage,
  filterQuery,
  filterToStorage,
  needsYou,
  searchWithFilter,
  type SessionFilter,
} from '../board/sessions.js';
import { PAGE_HEAD, tokens } from '../components/tokens.js';
import '../components/bw-board.js';

/**
 * The home page: the board, rendered on the server from the board server's
 * model so the first paint is the real board, then kept live by the feed
 * (issue #7; card spec, sections 9 and 10).
 *
 * The page also keeps the session filter (issue #81): from the URL's query
 * (`?session=web,api&group=session`), or, when the URL names none, from what
 * this browser kept last. The server reads the query too, so a filtered link
 * draws filtered from the first paint.
 */
export const pageData = definePageData(async (event) => {
  const at = event.path.indexOf('?');
  return {
    ...(await loadPageBoard(event)),
    // Written again from the filter, not copied from the request.
    search: at === -1 ? '' : filterQuery(event.path.slice(at)),
    seoTitle: 'boardwalk',
    seoHead: PAGE_HEAD + '<script src="/write-key.js"></script>',
  };
});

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

  private markFailed = false;

  private async readAll(): Promise<void> {
    this.markFailed = !(await markRead({ key: null }).catch(() => false));
    this.requestUpdate();
  }

  private membership: Membership | null = null;
  private decodedFrom: unknown = undefined;
  private decoded: PageBoard = NO_BOARD;
  /** The session filter (issue #81). In the browser, set from the URL or local storage when the page connects. */
  private filter: SessionFilter | null = null;

  /** The filter on the server: the one the request's query named. */
  private serverFilter(): SessionFilter {
    const search = (this.serverData as { search?: unknown } | null)?.search;
    return (typeof search === 'string' && filterFromSearch(search)) || NO_FILTER;
  }

  /**
   * The filter in the browser: the URL's, or else the one this browser kept,
   * which is then written into the URL so the address says what is shown.
   */
  private browserFilter(): SessionFilter {
    const fromUrl = filterFromSearch(location.search);
    if (fromUrl) return fromUrl;
    let kept: SessionFilter | null = null;
    try {
      kept = filterFromStorage(localStorage.getItem(FILTER_STORAGE_KEY));
    } catch {
      // Storage the browser refuses (a private window, a policy): no filter kept.
    }
    if (!kept) return NO_FILTER;
    this.writeUrl(kept);
    return kept;
  }

  /**
   * The filter into the address, in place: a click on a chip is not a new
   * page, so Back still leaves the board. history.state is kept for the
   * router.
   */
  private writeUrl(filter: SessionFilter): void {
    const search = searchWithFilter(location.search, filter);
    if (search === location.search) return;
    history.replaceState(history.state, '', `${location.pathname}${search}${location.hash}`);
  }

  private onFilter = (event: Event): void => {
    const next = (event as CustomEvent<SessionFilter>).detail;
    this.filter = next;
    this.writeUrl(next);
    try {
      localStorage.setItem(FILTER_STORAGE_KEY, filterToStorage(next));
    } catch {
      // Not kept: the URL still holds the filter for this tab.
    }
    this.requestUpdate();
  };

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
    this.filter = this.browserFilter();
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
    // Every agent counts, shown or hidden by the session filter.
    const need = this.membership.feed.view.cards.filter(needsYou).length;
    const title = need ? `(${need}) boardwalk` : 'boardwalk';
    if (document.title !== title) document.title = title;
  }

  render() {
    const view = this.membership?.feed.view ?? viewOf(this.board());
    const filter = this.filter ?? this.serverFilter();
    return html`<bw-board
      .view=${this.markFailed ? {
        ...view,
        warnings: [...view.warnings, { code: 'write-failed', text: 'Could not mark all read. Try again.' }],
      } : view}
      .filter=${filter}
      data-model=${view.model}
      @bw-read-all=${this.readAll}
      @bw-filter=${this.onFilter}
    ></bw-board>`;
  }
}

export default HomePage;
