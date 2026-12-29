import { describe, expect, it } from 'vitest';
import { answersOf, chatHeight, collapses, elapsed, lineDiff } from '../webview/flow/chatModel';

describe('chat height', () => {
  it('is about a third by default and never above 70%', () => {
    expect(chatHeight(undefined, 1000, 90)).toBe(340);
    expect(chatHeight(5000, 1000, 90)).toBe(700);
  });
  it('always leaves room for the composer', () => {
    expect(chatHeight(10, 1000, 90)).toBeGreaterThan(90);
    expect(collapses(100, 90)).toBe(true);
    expect(collapses(200, 90)).toBe(false);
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
