import { html } from 'lit';
import { customElement } from 'lit/decorators.js';
import { LitroPage } from '@beatzball/litro/runtime';

/**
 * The home page. For now it only proves the app builds and serves; the board
 * itself (columns of cards from `roost status --json`) arrives with issue #7.
 */
@customElement('page-home')
export class HomePage extends LitroPage {
  render() {
    return html`
      <main>
        <h1>boardwalk: nothing to show yet</h1>
      </main>
    `;
  }
}

export default HomePage;
