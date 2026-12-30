import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/shared/chat';
import { changedParts, cut, firstChangedLine, firstRow, itemOf, itemsOf, nextFile, piecesOfRow, readDiff, sameRow, widthOf } from '../webview/flow/reviewModel';

const lines = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `line ${from + i}`);
const diff = (before: string[] | null, after: string[] | null) => readDiff({ id: '1', before: before && before.join('\n'), after: after && after.join('\n') }, 'a.ts');
const none = new Set<number>();
/** "3": a row, "3-9": folded rows. */
const shown = (d: ReturnType<typeof diff>, opened = none) => itemsOf(d, opened).map((i) => ('row' in i ? `${i.row}` : `${i.from}-${i.to}`));
const file = (id: string): ChangedFile => ({ id, name: `${id}.ts`, state: 'edited', added: 1, removed: 0 });

describe('review', () => {
  it('folds long unchanged stretches and keeps three lines around a change', () => {
    const before = lines(40);
    const after = [...before];
    after[14] = 'new';
    after[35] = 'new';
    const d = diff(before, after);
    // Rows 14 and 15 are the first change, 36 and 37 the second; the last four lines are too few to fold.
    expect(shown(d)).toEqual(['0-11', '11', '12', '13', '14', '15', '16', '17', '18', '19-33', '33', '34', '35', '36', '37', '38', '39', '40', '41']);
    expect(d.changes).toEqual([{ from: 14, to: 16 }, { from: 36, to: 38 }]);
    expect(shown(d, new Set([5]))[0]).toBe('0');
    const items = itemsOf(d, none);
    expect(itemOf(items, 5)).toBe(0);
    expect(firstRow(items[itemOf(items, 25)])).toBe(19);
    expect(itemOf(items, 41)).toBe(items.length - 1);
  });

  it('shows everything when nothing changed, or everything is new', () => {
    expect(shown(diff(lines(30), lines(30)))).toHaveLength(30);
    expect(shown(diff(null, lines(30)))).toHaveLength(30);
    expect(shown(diff(null, null))).toEqual([]);
  });

  it('finds the line to open', () => {
    expect(firstChangedLine(diff(['a', 'b'], ['a', 'x', 'b']))).toBe(2);
    expect(firstChangedLine(diff(['a', 'b', 'c'], ['a', 'c']))).toBe(2);
    expect(firstChangedLine(diff(['a', 'b'], ['a']))).toBe(1);
    expect(firstChangedLine(diff(['a'], ['a']))).toBe(1);
  });

  it('keeps its place when more is written above', () => {
    const before = lines(50);
    const one = diff(before, [...before.slice(0, 30), 'new a', 'new b', ...before.slice(30)]);
    const two = diff(before, ['top', 'top', ...before.slice(0, 30), 'new a', 'new b', ...before.slice(30)]);
    for (const row of [10, 31, 45]) expect(two.rows[sameRow(one.rows, row, two.rows)].text).toBe(one.rows[row].text);
    expect(sameRow([], 0, [])).toBe(0);
  });

  it('goes to the next file when one is done', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(file);
    expect(nextFile([a, b, c], 'b', [a, c])).toBe('c');
    expect(nextFile([a, b, c], 'c', [a, b])).toBe('b');
    expect(nextFile([a], 'x', [b])).toBe('b');
    expect(nextFile([a], 'a', [])).toBe(null);
  });

  it('marks only the words that changed', () => {
    const at = (text: string, ranges: [number, number][]) => ranges.map(([from, to]) => text.slice(from, to));
    const [a, b] = ['const name = user.name;', 'const name = user.fullName ?? "";'];
    const parts = changedParts(a, b);
    expect(at(a, parts.a)).toEqual(['name']);
    expect(at(b, parts.b)).toEqual(['fullName ?? ""']);
    expect(changedParts('a', 'a')).toEqual({ a: [], b: [] });
  });

  it('pairs a line with the one that replaces it, not with the one next to it', () => {
    const d = diff(['a', '  return db.find(id);', 'b'], ['a', '  // Only their own.', '  return db.find(id, user);', 'b']);
    expect([...d.partners]).toEqual([[1, 3], [3, 1]]);
    expect(piecesOfRow(d, 3).filter((p) => p.changed).map((p) => p.text).join('')).toBe(', user');
    expect(piecesOfRow(d, 3).map((p) => p.text).join('')).toBe('  return db.find(id, user);');
    expect(piecesOfRow(d, 2)).toEqual([{ kind: 'plain', text: '  ', changed: false }, { kind: 'comment', text: '// Only their own.', changed: false }]);
  });

  it('cuts without losing text', () => {
    expect(cut([{ kind: 'keyword', text: 'const' }, { kind: 'plain', text: ' abc' }], [[3, 7]]).map((p) => [p.text, p.changed])).toEqual([
      ['con', false], ['st', true], [' a', true], ['bc', false],
    ]);
  });

  it('measures lines in columns', () => {
    expect([widthOf('abc'), widthOf('\ta'), widthOf('a\tb'), widthOf('日本'), widthOf('😀')]).toEqual([3, 5, 5, 4, 2]);
  });
});
