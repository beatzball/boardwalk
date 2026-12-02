/**
 * The colours in components/tokens.ts against WCAG 2.2, in both themes:
 * text at least 4.5:1 on what it is drawn on (AA), and a focus ring at
 * least 3:1 (non-text contrast). Each pair is one the board or the detail
 * draws; add the pair here when a component draws a new one.
 */
import { describe, expect, it } from 'vitest';
import { stateStyles, tokens } from '../components/tokens.js';

type Theme = Record<string, string>;

/** The `--bw-*` colours of each theme, as tokens.ts sets them. */
function themes(): { light: Theme; dark: Theme } {
  const text = tokens.cssText;
  const darkAt = text.indexOf('@media (prefers-color-scheme: dark)');
  const read = (part: string): Theme =>
    Object.fromEntries([...part.matchAll(/--bw-([\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1]!, m[2]!]));
  const light = read(text.slice(0, darkAt));
  const darkPart = text.slice(darkAt);
  const dark = { ...light, ...read(darkPart.slice(0, darkPart.indexOf('@media', 1))) };
  return { light, dark };
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Text: [ink, background]. */
const TEXT: Array<[string, string]> = [
  ['ink', 'surface'], ['ink', 'bg'], ['muted', 'surface'], ['muted', 'bg'], ['ink', 'line'],
  ['needs-you-on', 'needs-you'], ['failed-on', 'failed'], ['working-on', 'working'],
  ['waiting-on', 'waiting'], ['done-on', 'done'], ['quiet-on', 'quiet'],
  ['needs-you', 'surface'], ['failed', 'surface'], ['working', 'surface'], ['waiting', 'surface'], ['done', 'surface'],
  ['lit-needs-you-ink', 'lit-needs-you'], ['lit-needs-you-muted', 'lit-needs-you'],
  ['lit-failed-ink', 'lit-failed'], ['lit-failed-muted', 'lit-failed'],
  ['warn-ink', 'warn-bg'], ['drop-ink', 'drop-bg'], ['focus', 'bg'], ['focus', 'surface'],
  ['ink', 'prompt-bg'], ['working', 'prompt-bg'], ['muted', 'prompt-bg'],
  ['ink', 'sunk'], ['muted', 'sunk'], ['waiting', 'sunk'], ['done', 'sunk'],
  ['needs-you', 'sunk'], ['working', 'sunk'], ['failed', 'sunk'],
];

/** Focus rings: [ring, what it is drawn on]. A lit card's ring is its ink. */
const FOCUS: Array<[string, string]> = [
  ['focus', 'bg'], ['focus', 'surface'],
  ['lit-needs-you-ink', 'lit-needs-you'], ['lit-failed-ink', 'lit-failed'],
];

describe('the colours in components/tokens.ts', () => {
  const both = themes();

  for (const [name, theme] of Object.entries(both)) {
    it(`${name}: every text pair meets AA, 4.5:1`, () => {
      for (const [fg, bg] of TEXT) {
        expect(theme[fg], `--bw-${fg}`).toBeDefined();
        expect(theme[bg], `--bw-${bg}`).toBeDefined();
        expect(contrast(theme[fg]!, theme[bg]!), `--bw-${fg} on --bw-${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`${name}: every focus ring is at least 3:1 on what it is drawn on`, () => {
      for (const [ring, bg] of FOCUS) {
        expect(contrast(theme[ring]!, theme[bg]!), `--bw-${ring} on --bw-${bg}`).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it("draws a lit element's focus ring in its own ink, not the page's blue", () => {
    const css = stateStyles.cssText.replace(/\s+/g, ' ');
    expect(css).toMatch(/\[data-lit\] a:focus-visible, \[data-lit\] button:focus-visible \{ outline-color: var\(--ink\); \}/);
    // The planted control for the check above: the blue would fail it.
    expect(contrast(both.dark['focus']!, both.dark['lit-needs-you']!)).toBeLessThan(3);
  });
});
