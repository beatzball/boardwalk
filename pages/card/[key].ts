import { css, html, isServer } from 'lit';
import { customElement } from 'lit/decorators.js';
import { definePageData } from '@beatzball/litro';
import { LitroPage, pageReset } from '@beatzball/litro/runtime';
import { afterEarlier, afterNewest, conversationMark, type CardDetail } from '../../board/detail.js';
import { joinFeed, type Membership } from '../../board/feed-browser.js';
import { decodePageDetail, failedDetail, keyFromParam, loadPageDetail } from '../../board/page-detail.js';
import { markRead } from '../../server/board/read.server.js';
import { cardDetail, earlierMessages } from '../../server/board/detail.server.js';
import { filterQuery } from '../../board/sessions.js';
import { PAGE_HEAD, tokens } from '../../components/tokens.js';
import '../../components/bw-detail.js';

/**
 * A card's detail page, `/card/<key>` (issue #8): the whole conversation,
 * rendered on the server so the first paint is the conversation, then kept
 * current through the same feed as the board.
 *
 * The feed carries cards, not conversations. When this card's conversation
 * may have moved on (a turn started or ended, a new prompt or reply; see
 * `conversationMark`), the page reads the newest page again with the
 * `cardDetail` action, and keeps any earlier messages it loaded, unless the
 * transcript is a new one (`/clear` keeps the card): then it starts over
 * from the new transcript's newest page (`afterNewest`). A card that
 * goes from the feed has closed: the page reads it once more, and the server
 * answers from its transcript and roost's kept replies.
 */
export const pageData = definePageData(async (event) => {
  const at = event.path.indexOf('?');
  return {
    ...(await loadPageDetail(event, keyFromParam(event.context.params?.key))),
    // The board's session filter, which the card's link carried here, for
    // "Back to the board" (issue #81). Written again from the filter, not
    // copied from the request.
    search: at === -1 ? '' : filterQuery(event.path.slice(at)),
    seoTitle: 'boardwalk: conversation',
    seoHead: PAGE_HEAD,
  };
});

/** A burst of card lines makes one read, this long after the first. */
const READ_AFTER_MS = 150;

// litro names a page's element after its path: card/[key].ts is page-card-key.
@customElement('page-card-key')
export class CardPage extends LitroPage {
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
  private decoded: CardDetail = failedDetail('', 'This page arrived without its conversation. Reload the page.');
  /** The detail as the page has it now: the server's, then each read since. */
  private current: CardDetail | null = null;
  /** The conversation mark of the card the current detail was read for. */
  private mark = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private reading = false;
  private readAgain = false;
  /** True once an earlier page is shown: a new read keeps the older cursor. */
  private hasEarlier = false;
  private loadingEarlier = false;

  /** The detail in the page data, decoded once per value. */
  private fromServer(): CardDetail {
    if (this.serverData !== this.decodedFrom) {
      this.decodedFrom = this.serverData;
      this.decoded = decodePageDetail(this.serverData) ?? this.decoded;
      this.current = null;
    }
    return this.decoded;
  }

  private detail(): CardDetail {
    return this.current ?? this.fromServer();
  }

  /** The key to follow: the card's own, which a `tmp:` key gives way to. */
  private followKey(): string {
    const d = this.detail();
    return d.card?.key ?? d.key;
  }

  connectedCallback(): void {
    // LitroPage reads the page data here, so the feed starts from it.
    super.connectedCallback();
    if (isServer) return;
    const d = this.detail();
    // Only opening the page consumes a turn. Live detail refreshes do not.
    if (d.card) void this.markOpened(d.card.key);
    this.mark = conversationMark(d.card);
    this.membership = joinFeed(
      { model: d.model, at: d.at, cards: d.card ? [d.card] : [], warnings: [] },
      () => this.onFeed(),
    );
  }

  private async markOpened(key: string): Promise<void> {
    if (await markRead({ key }).catch(() => false)) return;
    if (!this.isConnected || key !== this.followKey()) return;
    const detail = this.detail();
    this.current = {
      ...detail,
      warnings: [...detail.warnings, { code: 'read-failed', text: 'Could not mark this card read. Reopen it to try again.' }],
    };
    this.requestUpdate();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.membership?.leave();
    this.membership = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private onFeed(): void {
    const view = this.membership?.feed.view;
    if (view?.state === 'live') {
      const key = this.followKey();
      const mark = conversationMark(view.cards.find((c) => c.key === key));
      if (mark !== this.mark) {
        this.mark = mark;
        if (!this.timer) {
          this.timer = setTimeout(() => {
            this.timer = null;
            void this.readNewest();
          }, READ_AFTER_MS);
        }
      }
    }
    this.requestUpdate();
  }

  /** Read the newest page again; one read at a time, and one more if asked meanwhile. */
  private async readNewest(): Promise<void> {
    if (this.reading) {
      this.readAgain = true;
      return;
    }
    this.reading = true;
    try {
      const next = await cardDetail({ key: this.followKey() });
      if (!this.isConnected) return;
      // Merged with the detail as it is now, not as it was when the read
      // began: an earlier page can have joined it meanwhile, and the old
      // copy would drop that page and put its cursor back (seen in CI on
      // PR #96, a read of 93 ms that a click on "Show earlier messages" fell
      // inside).
      const after = afterNewest(this.detail(), next, this.hasEarlier);
      this.current = after.detail;
      this.hasEarlier = after.hasEarlier;
    } catch (err) {
      // The last good conversation stays, with a line that says it is not current.
      const why = err instanceof Error ? err.message : String(err);
      const was = this.detail();
      this.current = { ...was, warnings: [{ code: 'read-failed', text: `The conversation could not be read again: ${why}` }] };
    } finally {
      this.reading = false;
      this.requestUpdate();
      if (this.readAgain) {
        this.readAgain = false;
        void this.readNewest();
      }
    }
  }

  private async readEarlier(): Promise<void> {
    const was = this.detail();
    if (this.loadingEarlier || was.before === null) return;
    this.loadingEarlier = true;
    this.requestUpdate();
    try {
      const page = await earlierMessages({ key: this.followKey(), before: was.before, conversation: was.conversation });
      const merged = afterEarlier(this.detail(), was.conversation, page);
      if (merged) {
        this.hasEarlier = true;
        this.current = merged;
      } else {
        // The transcript changed under the page: start over from the new one.
        void this.readNewest();
      }
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      const now = this.detail();
      this.current = { ...now, warnings: [{ code: 'read-failed', text: `Earlier messages could not be read: ${why}` }] };
    } finally {
      this.loadingEarlier = false;
      this.requestUpdate();
    }
  }

  /**
   * Where "Back to the board" goes: the board with the session filter the
   * card's link carried (issue #81), so a filtered view, bookmarked or not,
   * survives a look at one card. The page's own address in the browser,
   * the page data's on the server.
   */
  private back(): string {
    if (!isServer) return `/${filterQuery(location.search)}`;
    const search = (this.serverData as { search?: unknown } | null)?.search;
    return `/${typeof search === 'string' ? search : ''}`;
  }

  render() {
    const d = this.detail();
    const view = this.membership?.feed.view;
    // Checks and the branch can change without moving the conversation
    // mark. Overlay only those fields, even if an older page read just ended.
    const live = view?.cards.find(card => card.key === this.followKey());
    return html`<bw-detail
      .detail=${d}
      .reviewCard=${live}
      .back=${this.back()}
      .state=${view?.state ?? 'fresh'}
      .asOf=${view?.asOf ?? d.at}
      .boardWarnings=${view?.warnings ?? []}
      .loadingEarlier=${this.loadingEarlier}
      data-model=${d.model}
      @bw-earlier=${() => void this.readEarlier()}
    ></bw-detail>`;
  }
}

export default CardPage;
