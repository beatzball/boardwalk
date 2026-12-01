import { describe, expect, it } from 'vitest';
import { html } from 'lit';
import { render } from '@lit-labs/ssr';
import { collectResult } from '@lit-labs/ssr/lib/render-result.js';
import '../pages/index.js';

describe('the home page', () => {
  it('renders on the server into a declarative shadow root', async () => {
    const out = await collectResult(render(html`<page-home></page-home>`));

    // The phone gets HTML first: the heading must be in the server's output,
    // inside the shadow root the browser attaches without running a script.
    expect(out).toContain('<template shadowroot="open" shadowrootmode="open">');
    expect(out).toContain('boardwalk: nothing to show yet');
  });
});
