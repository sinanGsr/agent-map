import { describe, expect, it } from 'vitest';
import { countChanges, diffRows, linesOf } from '../src/chat/textDiff';

const short = (before: string, after: string) => diffRows(before, after).map((r) => r.sign + r.text);
/** What must hold for any two texts. */
function check(before: string, after: string): void {
  const rows = diffRows(before, after);
  expect(rows.filter((r) => r.sign !== '+').map((r) => r.text)).toEqual(linesOf(before));
  expect(rows.filter((r) => r.sign !== '-').map((r) => r.text)).toEqual(linesOf(after));
  expect(rows.flatMap((r) => (r.old ? [r.old] : []))).toEqual(linesOf(before).map((_, i) => i + 1));
  expect(rows.flatMap((r) => (r.now ? [r.now] : []))).toEqual(linesOf(after).map((_, i) => i + 1));
  for (const r of rows) expect([r.old !== undefined, r.now !== undefined]).toEqual([r.sign !== '+', r.sign !== '-']);
  rows.forEach((r, i) => expect(r.sign === '-' && rows[i - 1]?.sign === '+').toBe(false));
}
/** Always the same "random" numbers, so a failure can be repeated. */
function dice(seed: number): (sides: number) => number {
  return (sides) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * sides);
  };
}
/** The shortest possible number of changed lines, the slow and certain way. */
function shortest(a: string[], b: string[]): number {
  let row = b.map((_, j) => j).concat(b.length);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = a[i - 1] === b[j - 1] ? row[j - 1] : 1 + Math.min(row[j], next[j - 1]);
    row = next;
  }
  return row[b.length];
}
const time = (work: () => void) => {
  work(); // warm up
  const start = performance.now();
  work();
  return performance.now() - start;
};

describe('diffRows', () => {
  it('puts removed lines before the ones that replace them', () => {
    expect(short('a\nb\nc\n', 'a\nx\ny\nc\n')).toEqual([' a', '-b', '+x', '+y', ' c']);
    expect(short('a\nb\nc\nd', 'a\nx\nd')).toEqual([' a', '-b', '-c', '+x', ' d']);
  });

  it('ignores newline style and a missing newline at the end', () => {
    expect(short('a\r\nb\r\n', 'a\nb')).toEqual([' a', ' b']);
    expect(short('a\n\n', 'a')).toEqual([' a', '-']);
  });

  it('knows empty texts', () => {
    expect(short('', '')).toEqual([]);
    expect(short('', 'a\n')).toEqual(['+a']);
    expect(short('a\nb', '')).toEqual(['-a', '-b']);
    expect(short('\n', '')).toEqual(['-']);
    expect(countChanges('a\nb', 'b\nc\nd')).toEqual({ added: 2, removed: 1 });
  });

  it('shows a new function as one piece', () => {
    expect(short('function a() {\n  x();\n}\n\nfunction c() {\n}\n', 'function a() {\n  x();\n}\n\nfunction b() {\n  y();\n}\n\nfunction c() {\n}\n').filter((r) => r[0] === '+')).toEqual([
      '+function b() {', '+  y();', '+}', '+',
    ]);
  });

  it('is correct for any two texts, and close to the shortest answer for small ones', () => {
    const roll = dice(7);
    let mine = 0;
    let best = 0;
    for (let n = 0; n < 1500; n++) {
      const letters = 1 + roll(9);
      const text = () => Array.from({ length: roll(24) }, () => 'abcdefghi'[roll(letters)] + (roll(9) ? '' : '\r')).join('\n').replace(/\r(?!\n)/g, '') + (roll(2) ? '\n' : '');
      const [a, b] = [text(), text()];
      check(a, b);
      const { added, removed } = countChanges(a, b);
      mine += added + removed;
      best += shortest(linesOf(a), linesOf(b));
    }
    expect(mine / best).toBeLessThan(1.05);
  });

  it('is correct when it gives up on the shortest answer', () => {
    const roll = dice(3);
    const text = (length: number) => Array.from({ length }, () => 'abcd'[roll(4)]).join('\n');
    for (const [n, m] of [[900, 1100], [2000, 40], [3, 3000], [1500, 1500]]) check(text(n), text(m));
    // Only repeated lines, one block missing in the middle.
    const lines = Array.from({ length: 6000 }, (_, i) => 'ab'[(i * i) % 3 & 1]);
    check(lines.join('\n'), [...lines.slice(0, 2000), ...lines.slice(3500)].join('\n'));
  });

  it('is fast for large files', () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => (i % 5 ? `  const value${i} = compute(${i % 97}, "some text here");` : i % 2 ? '}' : ''));
    const some = [...lines];
    for (let i = 50; i < 20_000; i += 1000) some.splice(i, 2, 'new line', `changed ${i}`, '}');
    const roll = dice(5);
    const noise = () => Array.from({ length: 20_000 }, () => `${roll(300)}`).join('\n');
    const [one, two] = [noise(), noise()];
    const [before, after] = [lines.join('\n'), some.join('\n')];
    // Twice the budget: a busy test machine must not fail this, a wrong algorithm must.
    expect(time(() => diffRows(before, after))).toBeLessThan(100);
    expect(time(() => diffRows(before, lines.map((l) => `${l}!`).join('\n')))).toBeLessThan(400);
    expect(time(() => diffRows(one, two))).toBeLessThan(400);
  });
});
