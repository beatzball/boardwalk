/**
 * What the page shows for each field, and above all what it shows when a
 * field is unknown (card spec, section 5, "shows when unknown").
 */
import { describe, expect, it } from 'vitest';
import {
  ageText,
  backgroundText,
  clockText,
  contextView,
  dirText,
  harnessText,
  nameText,
  plainMarks,
  projectText,
  promptText,
  reasonText,
  replyText,
  reviewView,
  subagentsText,
  tokensText,
  summaryText,
  showingText,
  hiddenText,
} from '../board/display.js';
import { card } from './lib/cards.js';

describe('what a card shows when a field is unknown', () => {
  it('harness: "unknown harness"', () => {
    expect(harnessText(null)).toBe('unknown harness');
    expect(harnessText('claude')).toBe('Claude Code');
    expect(harnessText('something-new')).toBe('something-new');
  });

  it('directory: "directory unknown"', () => {
    expect(dirText(null)).toBe('directory unknown');
    expect(dirText('~/src/x')).toBe('~/src/x');
  });

  it('project: "no project"', () => {
    expect(projectText(null)).toBe('no project');
  });

  it("name: the pane's %N when the name is empty", () => {
    expect(nameText(card({ name: '', pane: { roostId: null, id: '%7', session: 's', window: 0, index: 0 } }))).toBe(
      '%7',
    );
  });

  it('last prompt: "no prompt yet" for a harness whose transcript the board reads', () => {
    expect(promptText(card({ harness: 'claude', prompt: null }))).toBe('no prompt yet');
    expect(promptText(card({ harness: 'codex', prompt: null }))).toBe('no prompt yet');
  });

  it('last prompt: "not recorded by <harness>" for one it does not', () => {
    expect(promptText(card({ harness: 'opencode', prompt: null }))).toBe('not recorded by opencode');
    expect(promptText(card({ harness: 'copilot', prompt: null }))).toBe('not recorded by copilot');
    expect(promptText(card({ harness: 'pi', prompt: null }))).toBe('not read in Phase 1');
  });

  it('end of last reply: "no reply recorded"', () => {
    expect(replyText(card({ reply: null }))).toBe('no reply recorded');
    expect(replyText(card({ reply: { text: 'Done.', at: 1, final: true } }))).toBe('Done.');
  });

  it('blocked on: "a dialog roost could not name"', () => {
    expect(reasonText(card({ chip: 'needs-you', reason: null }))).toBe('a dialog roost could not name');
  });

  it('error reason: "failed, no reason recorded"', () => {
    expect(reasonText(card({ chip: 'failed', reason: null }))).toBe('failed, no reason recorded');
  });

  it('a reason the truth table gives is shown as it is', () => {
    expect(reasonText(card({ chip: 'failed', reason: 'API error (overloaded)' }))).toBe('API error (overloaded)');
    expect(reasonText(card({ chip: 'working', reason: null }))).toBeNull();
  });

  it("a WAITING card's question is shown without its Markdown marks (#77)", () => {
    // A peck's first question is always bold.
    expect(reasonText(card({ chip: 'waiting', reason: '**Q1 · How many retries**' }))).toBe('Q1 · How many retries');
    expect(reasonText(card({ chip: 'waiting', reason: '**Shall I merge it?**' }))).toBe('Shall I merge it?');
    expect(reasonText(card({ chip: 'waiting', reason: 'Run `npm test` *again*, or _stop_?' }))).toBe(
      'Run npm test again, or stop?',
    );
  });

  it('every other reason keeps its marks: a dialog command reaches the person unchanged', () => {
    expect(reasonText(card({ chip: 'needs-you', reason: 'Bash: rm *.log **/*.tmp' }))).toBe('Bash: rm *.log **/*.tmp');
    expect(reasonText(card({ chip: 'failed', reason: 'API error (`overloaded`)' }))).toBe('API error (`overloaded`)');
  });

  it('plainMarks drops the marks of bold, italic and code, and leaves a mark that opens nothing', () => {
    expect(plainMarks('**bold** and __bold__')).toBe('bold and bold');
    expect(plainMarks('*it* and _it_')).toBe('it and it');
    expect(plainMarks('`code`')).toBe('code');
    // Inside a code span nothing is a mark.
    expect(plainMarks('Should I run `ls **/*.ts` now?')).toBe('Should I run ls **/*.ts now?');
    // Marks that open nothing stay.
    expect(plainMarks('is a * b the same as b * a?')).toBe('is a * b the same as b * a?');
    expect(plainMarks('rename snake_case_name?')).toBe('rename snake_case_name?');
    expect(plainMarks('** not bold **')).toBe('** not bold **');
    expect(plainMarks('a lone ` backtick?')).toBe('a lone ` backtick?');
  });

  it('plainMarks reads the whole line: bold or italic around a code span loses its marks too', () => {
    // A peck question that names a command (PR #85 review).
    expect(plainMarks('**Q1 · What about `npm test`**')).toBe('Q1 · What about npm test');
    expect(reasonText(card({ chip: 'waiting', reason: '**Q1 · What about `npm test`**' }))).toBe(
      'Q1 · What about npm test',
    );
    expect(plainMarks('*run `ls **/*.ts` first?*')).toBe('run ls **/*.ts first?');
    expect(plainMarks('_`a_b`_ or `c` and **`d`**?')).toBe('a_b or c and d?');
    // A line that already holds a placeholder character is left as written.
    expect(plainMarks('**odd \uE000 line**')).toBe('**odd \uE000 line**');
  });

  it('context: the token count with no bar when the window is unknown; nothing with no count', () => {
    expect(contextView(null)).toBeNull();
    expect(contextView({ used: 45_000, window: null })).toEqual({ text: '45k tokens', fraction: null });
    expect(contextView({ used: 50_000, window: 200_000 })).toEqual({ text: '50k of 200k', fraction: 0.25 });
  });

  it('subagents and background work: nothing when not reported', () => {
    expect(subagentsText(null)).toBeNull();
    expect(subagentsText(0)).toBeNull();
    expect(subagentsText(2)).toBe('2 subagents');
    expect(backgroundText(null)).toBeNull();
    expect(backgroundText('held')).toBe('background work');
    expect(backgroundText(1)).toBe('1 background task');
  });

  it('review state: nothing when unknown or when there is nothing to show', () => {
    expect(reviewView(null)).toBeNull();
    expect(reviewView({ added: 0, removed: 0, dirty: false, ahead: 0, behind: null, pr: null, at: 1 })).toBeNull();
  });

  it('review state: size, a dot for changes, ahead and behind, the pull request', () => {
    const view = reviewView({
      added: 42,
      removed: 18,
      dirty: true,
      ahead: 3,
      behind: 1,
      pr: { number: 12, draft: true, checks: 'fail' },
      at: 1,
    });
    expect(view).toEqual({
      size: '+42 −18',
      dirty: true,
      aheadBehind: '↑3 ↓1',
      pr: { text: '#12', draft: true, checks: 'fail' },
    });
  });
});

describe('times and counts', () => {
  const now = 1_796_140_000_000;
  it('says how long ago, in words', () => {
    expect(ageText(now / 1000 - 5, now)).toBe('just now');
    expect(ageText(now / 1000 + 60, now)).toBe('just now');
    expect(ageText(now / 1000 - 4 * 60, now)).toBe('4 min ago');
    expect(ageText(now / 1000 - 3 * 3600, now)).toBe('3 h ago');
    expect(ageText(now / 1000 - 2 * 86400, now)).toBe('2 d ago');
  });

  it('writes a time of day as HH:MM:SS', () => {
    expect(clockText(new Date(2026, 11, 1, 9, 5, 7).getTime())).toBe('09:05:07');
  });

  it('writes token counts short', () => {
    expect(tokensText(812)).toBe('812');
    expect(tokensText(4210)).toBe('4.2k');
    expect(tokensText(45_000)).toBe('45k');
    expect(tokensText(1_200_000)).toBe('1.2M');
  });
});

describe('the words for the session filter (issue #81)', () => {
  it('the summary counts every agent, and says how many that need you are hidden', () => {
    expect(summaryText(1, 0)).toBe('1 agent');
    expect(summaryText(9, 1)).toBe('9 agents, 1 needs you');
    expect(summaryText(9, 3)).toBe('9 agents, 3 need you');
    expect(summaryText(9, 1, 1)).toBe('9 agents, 1 needs you, in a hidden session');
    expect(summaryText(9, 3, 3)).toBe('9 agents, 3 need you, all in hidden sessions');
    expect(summaryText(9, 3, 1)).toBe('9 agents, 3 need you, 1 of them in a hidden session');
    expect(summaryText(9, 3, 2)).toBe('9 agents, 3 need you, 2 of them in hidden sessions');
  });

  it('says what is shown, and what each column holds in hidden sessions', () => {
    expect(showingText(3, 9, 12, 40)).toBe('Showing 3 of 9 sessions, 12 of 40 agents');
    expect(showingText(1, 2, 1, 1)).toBe('Showing 1 of 2 sessions, 1 of 1 agent');
    expect(showingText(0, 2, 0, 3)).toBe('Showing no sessions. All 3 agents are hidden.');
    expect(showingText(0, 1, 0, 1)).toBe('Showing no sessions. The 1 agent is hidden.');
    expect(hiddenText(1)).toBe('1 more in a hidden session');
    expect(hiddenText(4)).toBe('4 more in hidden sessions');
  });
});
