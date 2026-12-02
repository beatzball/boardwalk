/**
 * The card detail's Markdown (server/board/markdown.ts, issue #8): an
 * agent's reply is rendered, and raw HTML in it is escaped, never rendered.
 * The browser suite (test/browser/detail.spec.ts) proves nothing runs on the
 * page; this proves what the server writes.
 */
import { describe, expect, it } from 'vitest';
import { HIGHLIGHT_MAX_CHARS, renderMarkdown } from '../server/board/markdown.js';

/** Every element name in some HTML. */
function tags(html: string): string[] {
  return [...html.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)/g)].map((m) => m[1]!.toLowerCase());
}

describe('raw HTML in a reply', () => {
  it('is escaped: a script and an img with onerror come out as text', () => {
    const out = renderMarkdown('Look: <script>window.__ran = 1</script> and <img src=x onerror="window.__ran = 2">');
    expect(tags(out)).toEqual(['p']);
    expect(out).toContain('&lt;script&gt;window.__ran = 1&lt;/script&gt;');
    expect(out).toContain('&lt;img src=x onerror=&quot;window.__ran = 2&quot;&gt;');
  });

  it('is escaped as a block of its own, and inside a list or a quote', () => {
    const out = renderMarkdown('<div onclick="x()">\n<iframe src="https://example.com"></iframe>\n</div>\n\n- <b>bold?</b>\n\n> <svg onload="x()">');
    expect(tags(out).filter((t) => !['p', 'ul', 'li', 'blockquote'].includes(t))).toEqual([]);
    expect(out).toContain('&lt;iframe');
    expect(out).toContain('&lt;svg onload=&quot;x()&quot;&gt;');
  });

  it('is escaped inside code too', () => {
    const out = renderMarkdown('```html\n<script>alert(1)</script>\n```\n\n`<img onerror=x>`');
    expect(out).not.toMatch(/<script|<img/i);
    expect(out).toContain('&lt;img onerror=x&gt;');
  });

  it('cannot end the page data early: `<!--<script` stays text', () => {
    const out = renderMarkdown('before <!--<script> after');
    expect(out).not.toContain('<!--');
    expect(out).toContain('&lt;!--&lt;script&gt;');
  });
});

describe('links and pictures', () => {
  it('a web link opens in a new tab, with no opener and no referrer', () => {
    expect(renderMarkdown('[docs](https://example.com/a)')).toContain(
      '<a href="https://example.com/a" target="_blank" rel="noopener noreferrer nofollow">docs</a>',
    );
  });

  it('a file path, a relative link and a script URL are not links', () => {
    const out = renderMarkdown('[a.ts](src/a.ts) [root](/etc/passwd) [file](file:///etc/hosts) [js](javascript:alert(1))');
    expect(out).not.toContain('<a ');
    expect(out).toContain('<span class="link-text" title="src/a.ts">a.ts</span>');
    expect(out).toContain('<span class="link-text" title="/etc/passwd">root</span>');
    // markdown-it refuses a javascript: link itself, so its Markdown stays text.
    expect(out).toContain('[js](javascript:alert(1))');
  });

  it('a picture is never fetched: no img element', () => {
    const out = renderMarkdown('![tracking](https://example.com/pixel.png) ![data](data:image/png;base64,AAAA)');
    expect(out).not.toMatch(/<img/i);
  });

  it('a bare URL stays text, as the agent wrote it', () => {
    expect(renderMarkdown('see https://example.com/x')).toBe('<p>see https://example.com/x</p>\n');
  });
});

describe('Markdown', () => {
  it('renders headings, lists, emphasis, tables and inline code', () => {
    const out = renderMarkdown('## Done\n\n- **one**\n- `two`\n\n| a | b |\n|---|---|\n| 1 | 2 |');
    expect(out).toContain('<h2>Done</h2>');
    expect(out).toContain('<li><strong>one</strong></li>');
    expect(out).toContain('<code>two</code>');
    expect(out).toContain('<td>1</td>');
  });

  it('highlights a fenced block in a language it knows', () => {
    const out = renderMarkdown('```ts\nconst a: number = 1;\n```');
    expect(out).toContain('<span class="hljs-keyword">const</span>');
  });

  it('shows a block in a language it does not know plain, escaped', () => {
    const out = renderMarkdown('```brainfun\n<a> & b\n```');
    expect(out).toContain('&lt;a&gt; &amp; b');
    expect(out).not.toContain('hljs');
  });

  it('shows a block past the highlight limit plain', () => {
    const code = 'const x = 1;\n'.repeat(Math.ceil(HIGHLIGHT_MAX_CHARS / 13) + 1);
    const out = renderMarkdown(`\`\`\`ts\n${code}\`\`\``);
    expect(out).not.toContain('hljs');
  });
});
