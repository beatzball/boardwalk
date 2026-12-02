/**
 * Markdown to HTML for the card detail (issue #8), on the server only.
 *
 * An agent's reply is text that anything the agent read could have shaped,
 * so it is never trusted as HTML. The renderer is markdown-it (MIT) with raw
 * HTML off: a `<script>` or an `<img onerror>` in a reply comes out as the
 * text `&lt;script&gt;`, never as an element. Code is highlighted with
 * highlight.js (BSD-3-Clause), which escapes the code it wraps in spans.
 *
 * What else is turned off, and why:
 *
 * - **images**: a picture in a reply would be fetched from wherever the
 *   reply says. The board's CSP refuses other hosts anyway; turning the rule
 *   off means nothing is even asked for. The Markdown stays as text.
 * - **links that are not `http:` or `https:`**: a relative link, a file path
 *   or a `file:` URL would point into the board itself or at the disk. File
 *   paths are shown as text in Phase 1 (the scoped file viewer is Phase 5).
 *   Such a link shows its text, with its target in a tooltip.
 * - **linkify and typographer**: a bare path or URL stays exactly as the
 *   agent wrote it.
 *
 * A web link opens in a new tab with no opener and no referrer, so the page
 * it opens cannot reach back into the board.
 */
import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

// The languages agents write most, registered one by one: the full set is
// ten times the size, and the server loads it for nothing. A fence naming
// any other language is shown plain. highlight.js's own aliases come with
// each (`ts`, `js`, `sh`, `zsh`, `py`, `yml`, `html`, ...).
for (const [name, lang] of Object.entries({
  bash,
  css,
  diff,
  go,
  javascript,
  json,
  markdown,
  python,
  rust,
  shell,
  sql,
  typescript,
  xml,
  yaml,
})) {
  hljs.registerLanguage(name, lang);
}

/**
 * A code block longer than this is shown plain. Highlighting is linear for
 * the grammars above, but a whole log pasted into a fence is not worth the
 * time, and a page must not wait on it.
 */
export const HIGHLIGHT_MAX_CHARS = 50_000;

const WEB_LINK = /^https?:\/\//i;

function highlight(code: string, lang: string): string {
  const name = lang.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!name || code.length > HIGHLIGHT_MAX_CHARS || !hljs.getLanguage(name)) return '';
  try {
    // `ignoreIllegals`: a fence whose code does not parse as its language is
    // still shown, highlighted as far as it goes.
    return hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
  } catch {
    // markdown-it escapes the code itself when this returns ''.
    return '';
  }
}

const md = new MarkdownIt({
  html: false,
  linkify: false,
  typographer: false,
  highlight,
});
md.disable('image');

const renderToken = md.renderer.renderToken.bind(md.renderer);

/** Each link_open that became plain text, so its link_close does too. */
const PLAIN = 'boardwalk-plain';

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]!;
  const href = String(token.attrGet('href') ?? '');
  if (!WEB_LINK.test(href)) {
    token.meta = { ...(token.meta ?? {}), [PLAIN]: true };
    return `<span class="link-text" title="${md.utils.escapeHtml(href)}">`;
  }
  token.attrSet('target', '_blank');
  token.attrSet('rel', 'noopener noreferrer nofollow');
  return self.renderToken(tokens, idx, options);
};

md.renderer.rules.link_close = (tokens, idx, options) => {
  // The matching open is the nearest link_open before this one at the same
  // nesting; links do not nest in Markdown, so the last one is it.
  for (let i = idx - 1; i >= 0; i--) {
    const t = tokens[i]!;
    if (t.type === 'link_open') return t.meta?.[PLAIN] ? '</span>' : renderToken(tokens, idx, options);
  }
  return renderToken(tokens, idx, options);
};

/** A reply as HTML that holds no element the reply wrote itself. */
export function renderMarkdown(text: string): string {
  return md.render(text);
}
