import { describe, expect, it } from 'vitest';
import { codeChunks, inline, parse } from '../webview/flow/markdown';

describe('inline', () => {
  it('reads bold, italic, code and strike', () => {
    expect(inline('a **b** *c* `d` ~~e~~ _f_')).toEqual([
      'a ', { t: 'b', c: ['b'] }, ' ', { t: 'i', c: ['c'] }, ' ', { t: 'code', text: 'd' }, ' ', { t: 's', c: ['e'] }, ' ', { t: 'i', c: ['f'] },
    ]);
  });
  it('nests, also with three stars', () => {
    expect(inline('***x***')).toEqual([{ t: 'b', c: [{ t: 'i', c: ['x'] }] }]);
    expect(inline('**a `b**` c**')).toEqual([{ t: 'b', c: ['a ', { t: 'code', text: 'b**' }, ' c'] }]);
    expect(inline('*a **b** c*')).toEqual([{ t: 'i', c: ['a ', { t: 'b', c: ['b'] }, ' c'] }]);
  });
  it('leaves code names and math alone', () => {
    for (const s of ['my_file_name.ts', '2 * 3 * 4', '__init__.py'.slice(2), 'a ** b', '<b>x</b>', '~5 min']) expect(inline(s)).toEqual([s]);
  });
  it('handles escapes', () => expect(inline('\\*a\\*')).toEqual(['*a*']));
  it('reads links, with brackets in the address', () => {
    expect(inline('see [x](https://a.b/c_(d)) now')).toEqual(['see ', { t: 'link', c: ['x'], url: 'https://a.b/c_(d)' }, ' now']);
    expect(inline('a[0](b')).toEqual(['a[0](b']);
  });
  it('closes what is still being written, only while streaming', () => {
    expect(inline('a **bo', true)).toEqual(['a ', { t: 'b', c: ['bo'] }]);
    expect(inline('a **bo')).toEqual(['a **bo']);
    expect(inline('a `co', true)).toEqual(['a ', { t: 'code', text: 'co' }]);
    expect(inline('a **', true)).toEqual(['a ']);
    expect(inline('[lab](http://x', true)).toEqual([{ t: 'link', c: ['lab'], url: '' }]);
  });
  it('stays fast on hostile text', () => {
    const t = performance.now();
    for (const s of ['*a ', '[', '`', '**a', '_a ', '[a](', '`` ` ']) inline(s.repeat(20_000));
    parse('> '.repeat(5000) + 'x');
    parse('- '.repeat(5000) + 'x');
    expect(performance.now() - t).toBeLessThan(1500);
  });
});

describe('blocks', () => {
  it('reads headings, paragraphs and rules', () => {
    expect(parse('# A\ntext\nmore\n\n---')).toEqual([{ t: 'h', level: 1, c: ['A'] }, { t: 'p', c: ['text\nmore'] }, { t: 'hr' }]);
  });
  it('reads fenced code, finished or not', () => {
    expect(parse('```ts\na\n\n  b\n```\nx')).toEqual([{ t: 'code', lang: 'ts', text: 'a\n\n  b' }, { t: 'p', c: ['x'] }]);
    expect(parse('```ts\na\n``', true)).toEqual([{ t: 'code', lang: 'ts', text: 'a' }]);
    expect(parse('````md\n```\nx\n```\n````')).toEqual([{ t: 'code', lang: 'md', text: '```\nx\n```' }]);
  });
  it('reads nested lists', () => {
    expect(parse('1. a\n  - b\n2. c')).toEqual([{ t: 'list', ordered: true, start: 1, items: [
      [{ t: 'p', c: ['a'] }, { t: 'list', ordered: false, start: 1, items: [[{ t: 'p', c: ['b'] }]] }], [{ t: 'p', c: ['c'] }]] }]);
  });
  it('keeps code inside a list item, and one list across blank lines', () => {
    const [list, ...rest] = parse('- a\n\n  ```\n  x\n  ```\n\n- b\n\nend');
    expect(list).toEqual({ t: 'list', ordered: false, start: 1, items: [[{ t: 'p', c: ['a'] }, { t: 'code', lang: '', text: 'x' }], [{ t: 'p', c: ['b'] }]] });
    expect(rest).toEqual([{ t: 'p', c: ['end'] }]);
  });
  it('starts a list right after a paragraph, but not at a year', () => {
    expect(parse('Do:\n- a').map((b) => b.t)).toEqual(['p', 'list']);
    expect(parse('It was\n2024. Good').map((b) => b.t)).toEqual(['p']);
  });
  it('reads tables', () => {
    expect(parse('| a | b |\n|---|:-:|\n| `x|y` | 2 |\n| 3 |')).toEqual([{ t: 'table', head: [['a'], ['b']], rows: [[[{ t: 'code', text: 'x|y' }], ['2']], [['3'], []]] }]);
    expect(parse('a | b')).toEqual([{ t: 'p', c: ['a | b'] }]);
  });
  it('reads quotes', () => expect(parse('> a\n> b')).toEqual([{ t: 'quote', c: [{ t: 'p', c: ['a\nb'] }] }]));
  it('never throws on any beginning of a text', () => {
    const s = '# T\n1. **a** `b`\n   - c [l](u)\n\n> q\n\n| a | b |\n|--|--|\n| 1 | 2 |\n\n```js\nx\n```\nend *i*';
    for (let i = 0; i <= s.length; i++) parse(s.slice(0, i), true);
  });
});

describe('codeChunks', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');
  it('cuts after every 100 lines and loses nothing', () => {
    expect(codeChunks(lines(250)).map((c) => c.split('\n').length)).toEqual([101, 101, 50]); // 100 lines and what follows the last break
    for (const text of ['', '\n', lines(100), `${lines(100)}\n`, `${lines(200)}\n\n`]) expect(codeChunks(text).join('')).toBe(text);
  });
  it('leaves finished pieces as they are while the text grows', () => {
    const text = lines(300);
    expect(codeChunks(text).slice(0, 2)).toEqual(codeChunks(text.slice(0, 2000)).slice(0, 2));
  });
});
