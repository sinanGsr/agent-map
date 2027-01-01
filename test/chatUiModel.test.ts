import { describe, expect, it } from 'vitest';
import { answersOf, chatWidth, elapsed, folds, lineDiff, modelLabel, modelName } from '../webview/flow/chatModel';

describe('chat width', () => {
  it('is 28% by default, never above half, and never too narrow for its buttons', () => {
    expect(chatWidth(undefined, 1500)).toBe(420);
    expect(chatWidth(0.9, 1500)).toBe(750);
    expect(chatWidth(0.05, 1500)).toBe(280);
    expect(chatWidth(undefined, 700)).toBe(280);
  });
  it('folds away when dragged to the edge', () => {
    expect([100, 250].map(folds)).toEqual([true, false]);
  });
});

describe('model names', () => {
  const m = (name: string, hint: string, value = name) => ({ value, id: `id-${value}`, name, hint, efforts: [], auto: true });
  it('say the version', () => {
    expect(modelName(m('Opus', 'Opus 5.6 · For complex work'))).toEqual({ name: 'Opus 5.6', hint: 'For complex work' });
    const info = { models: [m('Default (recommended)', 'Opus 5.6 · For complex work', 'default')], commands: [] };
    expect(modelLabel(info, { busy: false, mode: 'settings', model: 'default', effort: '', ponytail: false })).toBe('Opus 5.6');
  });
  it('stay as they are when the description says something else', () => {
    expect(modelName(m('Custom', 'Set by your company · internal')).name).toBe('Custom');
    expect(modelName(m('Custom', '')).name).toBe('Custom');
  });
});

it('formats the elapsed time', () => {
  expect([0, 12_900, 65_000].map(elapsed)).toEqual(['0s', '12s', '1m 05s']);
});

describe('answers', () => {
  const q = [{ question: 'Which?', options: [] }, { question: 'What else?', multiSelect: true, options: [] }];
  it('joins labels and the other text', () => {
    expect(answersOf(q, [{ labels: ['A'] }, { labels: ['B', 'C'], other: ' D ' }])).toEqual({ 'Which?': 'A', 'What else?': 'B, C, D' });
  });
  it('is null until every question has an answer', () => {
    expect(answersOf(q, [{ labels: ['A'] }, { labels: [] }])).toBeNull();
    expect(answersOf(q, [{ labels: ['A'] }, { labels: ['B'], other: ' ' }])).toBeNull();
  });
});

describe('line diff', () => {
  const show = (a: string, b: string) => lineDiff(a, b).map((l) => l.sign + l.text);
  it('shows the change with a little context', () => {
    expect(show('1\n2\n3\n4\n5\n6\n7', '1\n2\n3\nX\n5\n6\n7')).toEqual([' 2', ' 3', '-4', '+X', ' 5', ' 6']);
  });
  it('keeps equal lines inside a change', () => expect(show('a\nb\nc', 'x\nb\ny')).toEqual(['-a', '+x', ' b', '-c', '+y']));
  it('handles new and emptied text', () => {
    expect(show('', 'a\nb')).toEqual(['+a', '+b']);
    expect(show('a', '')).toEqual(['-a']);
  });
  it('stays quick on big texts', () => {
    const big = (p: string) => Array.from({ length: 5000 }, (_, i) => p + i).join('\n');
    expect(lineDiff(big('a'), big('b'))).toHaveLength(10_000);
  });
});
