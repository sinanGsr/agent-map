// A small Markdown renderer for Claude's answers. Two halves: `parse` (pure, unit-tested) turns text
// into plain objects, `createMarkdown` turns those into DOM nodes. Never innerHTML: the text comes
// from an AI and from the user's code, so HTML in it is shown as text.
import { h } from './dom';

export type Inline =
  | string
  | { t: 'code'; text: string }
  | { t: 'b' | 'i' | 's'; c: Inline[] }
  | { t: 'link'; c: Inline[]; url: string };

export type Block =
  | { t: 'p'; c: Inline[] }
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'code'; lang: string; text: string }
  | { t: 'list'; ordered: boolean; start: number; items: Block[][] }
  | { t: 'quote'; c: Block[] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { t: 'hr' };

// ---------- blocks ----------

const FENCE = /^\s*(`{3,}|~{3,})\s*([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+|$)/;
/** Deeper nesting than this is noise, and would only risk a stack overflow. */
const MAX_DEPTH = 8;

const indentOf = (line: string) => line.length - line.trimStart().length;
const isRule = (line: string) => /^([-*_])\1{2,}$/.test(line.replace(/\s/g, ''));

/**
 * @param open the text is still being written: what is unfinished at its very end is shown as if it
 * were closed, so bold text and code do not first flash up as raw ** and `.
 */
export function parse(text: string, open = false): Block[] {
  return blocks(text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'), open, 0);
}

function blocks(lines: string[], open: boolean, depth: number): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const indent = indentOf(line);
      const body: string[] = [];
      let closed = false;
      for (i++; i < lines.length && !closed; i++) {
        const t = lines[i].trim();
        closed = t.length >= fence[1].length && t === fence[1][0].repeat(t.length);
        if (!closed) body.push(lines[i].slice(Math.min(indent, indentOf(lines[i]))));
      }
      // The closing fence arrives in pieces too.
      if (!closed && open && /^\s*(`{1,2}|~{1,2})$/.test(body.at(-1) ?? '')) body.pop();
      out.push({ t: 'code', lang: fence[2].trim().split(/\s/)[0], text: body.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      i++;
      out.push({ t: 'h', level: heading[1].length, c: inline(heading[2].replace(/\s+#+\s*$/, '').trim(), open && i >= lines.length) });
      continue;
    }
    if (isRule(line)) {
      i++;
      out.push({ t: 'hr' });
      continue;
    }
    if (depth < MAX_DEPTH && line.trimStart().startsWith('>')) {
      const body: string[] = [];
      for (; i < lines.length && lines[i].trimStart().startsWith('>'); i++) body.push(lines[i].trimStart().replace(/^> ?/, ''));
      out.push({ t: 'quote', c: blocks(body, open && i >= lines.length, depth + 1) });
      continue;
    }
    if (depth < MAX_DEPTH && ITEM.test(line)) {
      const [list, next] = parseList(lines, i, open, depth);
      out.push(list);
      i = next;
      continue;
    }
    if (isTable(lines, i)) {
      const head = cells(line);
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) {
        const last = open && i === lines.length - 1;
        const row = cells(lines[i]);
        rows.push(head.map((_, k) => inline(row[k] ?? '', last)));
      }
      out.push({ t: 'table', head: head.map((c) => inline(c, false)), rows });
      continue;
    }
    const body = [line.trim()];
    for (i++; i < lines.length && lines[i].trim() && !interrupts(lines, i); i++) body.push(lines[i].trim());
    out.push({ t: 'p', c: inline(body.join('\n'), open && i >= lines.length) });
  }
  return out;
}

/** Does this line end the paragraph above it? "2024. was…" does not: only a list that starts at 1. */
function interrupts(lines: string[], i: number): boolean {
  const line = lines[i];
  const item = ITEM.exec(line);
  if (item && item[3] && (!/\d/.test(item[2]) || /^1[.)]$/.test(item[2]))) return true;
  return FENCE.test(line) || HEADING.test(line) || isRule(line) || line.trimStart().startsWith('>') || isTable(lines, i);
}

function parseList(lines: string[], from: number, open: boolean, depth: number): [Block, number] {
  const first = ITEM.exec(lines[from])!;
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items: string[][] = [];
  let content = 0;
  let i = from;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      // A blank line stays inside the list only when the list goes on after it.
      let next = i + 1;
      while (next < lines.length && !lines[next].trim()) next++;
      const more = lines[next];
      if (more === undefined || (indentOf(more) < base + 2 && !sameList(more))) break;
      items.at(-1)!.push('');
      continue;
    }
    const m = ITEM.exec(line);
    // Two spaces are enough to nest, also under "1.": that is how Claude often writes it.
    if (m && m[1].length < base + 2) {
      if (!sameList(line)) break;
      content = m[1].length + m[2].length + Math.min(4, Math.max(1, m[3].length));
      items.push([line.slice(content)]);
    } else if (indentOf(line) >= base + 2) items.at(-1)!.push(line.slice(Math.min(content, indentOf(line))));
    else if (lines[i - 1].trim() && !interrupts(lines, i)) items.at(-1)!.push(line.trim());
    else break;
  }
  const list: Block = {
    t: 'list',
    ordered,
    start: ordered ? parseInt(first[2], 10) : 1,
    items: items.map((item, k) => blocks(item, open && i >= lines.length && k === items.length - 1, depth + 1)),
  };
  return [list, i];

  function sameList(line: string): boolean {
    const m = ITEM.exec(line);
    return !!m && !isRule(line) && m[1].length < base + 2 && /\d/.test(m[2]) === ordered;
  }
}

function isTable(lines: string[], i: number): boolean {
  const next = lines[i + 1];
  if (!lines[i].includes('|') || !next?.includes('-') || !next.includes('|')) return false;
  const rule = cells(next);
  return rule.length === cells(lines[i]).length && rule.every((c) => /^:?-+:?$/.test(c));
}

function cells(line: string): string[] {
  const out = [''];
  let code = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && line[i + 1] === '|') {
      out[out.length - 1] += '|';
      i++;
    } else if (line[i] === '|' && !code) out.push('');
    else {
      if (line[i] === '`') code = !code;
      out[out.length - 1] += line[i];
    }
  }
  const trimmed = out.map((c) => c.trim());
  if (!trimmed[0]) trimmed.shift();
  if (trimmed.length && !trimmed.at(-1)) trimmed.pop();
  return trimmed;
}

// ---------- inside a line ----------

const WORD = /[\p{L}\p{N}_]/u;
const MARKS = { '**': 'b', __: 'b', '~~': 's', '*': 'i', _: 'i' } as const;

export function inline(text: string, open = false, depth = 0): Inline[] {
  const out: Inline[] = [];
  let plain = '';
  const flush = () => {
    if (plain) out.push(plain);
    plain = '';
  };
  const push = (node: Inline) => {
    flush();
    out.push(node);
  };
  // A mark without a closer has none further on either. Remembering that keeps this linear.
  const dead = new Set<string>();

  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? '')) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const run = runOf(text, i);
      const end = dead.has(run) ? -1 : closeCode(text, i + run.length, run);
      if (end >= 0 || (open && run.length < 3)) {
        const body = end >= 0 ? text.slice(i + run.length, end) : text.slice(i + run.length);
        // "`` `a` ``": the spaces only keep the backticks apart.
        if (body) push({ t: 'code', text: /^ .*[^ ].* $/s.test(body) ? body.slice(1, -1) : body });
        i = end >= 0 ? end + run.length : text.length;
      } else {
        dead.add(run);
        plain += run;
        i += run.length;
      }
      continue;
    }
    if (ch === '[' || (ch === '!' && text[i + 1] === '[')) {
      const link = linkAt(text, ch === '!' ? i + 1 : i, open);
      if (link) {
        push({ t: 'link', c: inline(link.label, false, depth + 1), url: link.url });
        i = link.end;
        continue;
      }
    }
    if ((ch === '*' || ch === '_' || ch === '~') && depth < MAX_DEPTH) {
      const mark = (text[i + 1] === ch ? ch + ch : ch) as keyof typeof MARKS;
      const from = i + mark.length;
      const opens = mark in MARKS && !!text[from]?.trim() && !(ch === '_' && i > 0 && WORD.test(text[i - 1]));
      const end = opens && !dead.has(mark) ? closeMark(text, from, mark) : -1;
      if (end >= 0 || (opens && open && mark.length === 2)) {
        push({ t: MARKS[mark], c: inline(text.slice(from, end >= 0 ? end : undefined), open && end < 0, depth + 1) });
        i = end >= 0 ? end + mark.length : text.length;
        continue;
      }
      if (opens) dead.add(mark);
      // The first half of what will be bold text.
      if (!(open && from >= text.length && mark.length === 2)) plain += mark;
      i = from;
      continue;
    }
    plain += ch;
    i++;
  }
  flush();
  return out;
}

function runOf(text: string, i: number): string {
  let end = i;
  while (text[end] === text[i]) end++;
  return text.slice(i, end);
}

function closeCode(text: string, from: number, run: string): number {
  for (let i = text.indexOf('`', from); i >= 0; i = text.indexOf('`', i)) {
    const found = runOf(text, i);
    if (found.length === run.length) return i;
    i += found.length;
  }
  return -1;
}

function closeMark(text: string, from: number, mark: string): number {
  const ch = mark[0];
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '`') {
      // Marks inside code are code.
      const run = runOf(text, i);
      const end = closeCode(text, i + run.length, run);
      i = (end >= 0 ? end + run.length : i + run.length) - 1;
    } else if (text[i] === ch) {
      const run = runOf(text, i).length;
      const after = text[i + run];
      const closes = !!text[i - 1].trim() && !(ch === '_' && after && WORD.test(after));
      // "***both***": the outer mark closes last. And "**" inside "*…*" is not its end.
      if (closes && i > from && (mark.length === 1 ? run % 2 === 1 : run >= 2)) return i + run - mark.length;
      i += run - 1;
    }
  }
  return -1;
}

/** No real address is longer, and it keeps text full of half links quick. */
const MAX_URL = 2000;

function linkAt(text: string, i: number, open: boolean): { label: string; url: string; end: number } | null {
  let close = i + 1;
  while (close < text.length && text[close] !== ']' && text[close] !== '[' && text[close] !== '\n') close++;
  if (text[close] !== ']' || text[close + 1] !== '(' || close === i + 1) return null;
  const label = text.slice(i + 1, close);
  let nested = 0;
  const limit = Math.min(text.length, close + 2 + MAX_URL);
  for (let k = close + 2; k < limit && text[k] !== '\n'; k++) {
    if (text[k] === '(') nested++;
    else if (text[k] === ')' && nested-- === 0) {
      const url = text.slice(close + 2, k).trim().replace(/\s+["'].*["']$/, '').replace(/^<(.*)>$/, '$1');
      return { label, url, end: k + 1 };
    }
  }
  // Still being written: the label is enough for now.
  return open && !text.includes('\n', close) ? { label, url: '', end: text.length } : null;
}

// ---------- drawing ----------

export interface Markdown {
  el: HTMLElement;
  update(text: string, streaming: boolean): void;
}

export function createMarkdown(): Markdown {
  const el = h('div', { class: 'c-md' });
  let drawn: { block: Block; key: string; el: HTMLElement }[] = [];
  return {
    el,
    update(text, streaming) {
      const next = parse(text, streaming);
      // Only what changed is redrawn (while streaming: the last block), so a selection or a scrolled
      // code block above it stays as the user left it.
      drawn = next.map((block, i) => {
        const key = JSON.stringify(block);
        const old = drawn[i];
        if (old?.key === key) return old;
        if (old && grow(old.el, old.block, block)) return { block, key, el: old.el };
        const fresh = drawBlock(block);
        if (old) old.el.replaceWith(fresh);
        else el.append(fresh);
        return { block, key, el: fresh };
      });
      while (el.children.length > drawn.length) el.lastElementChild!.remove();
    },
  };
}

/**
 * Turn the drawn `was` into `now` by touching only its new end. A long list, table or code block that
 * is still being written would otherwise be drawn from scratch 20 times a second.
 * False: the two are too different, draw it again.
 */
function grow(el: HTMLElement, was: Block, now: Block): boolean {
  if (was.t === 'code' && now.t === 'code' && was.lang === now.lang) {
    fillCode(el.querySelector('code')!, now.text);
    return true;
  }
  if (was.t === 'list' && now.t === 'list' && was.ordered === now.ordered && was.start === now.start) {
    renew(el, was.items, now.items, listItem);
    return true;
  }
  if (was.t === 'table' && now.t === 'table' && same(was.head, now.head)) {
    renew(el.querySelector('tbody')!, was.rows, now.rows, tableRow);
    return true;
  }
  return false;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** `parent` has one child per part of `was`: replace those that differ. */
function renew<T>(parent: Element, was: T[], now: T[], draw: (part: T) => HTMLElement): void {
  now.forEach((part, i) => {
    if (i >= was.length) parent.append(draw(part));
    else if (!same(was[i], part)) parent.children[i].replaceWith(draw(part));
  });
  while (parent.children.length > now.length) parent.lastElementChild!.remove();
}

const listItem = (item: Block[]) => h('li', {}, ...drawItem(item));
const tableRow = (row: Inline[][]) => h('tr', {}, ...row.map((c) => h('td', {}, ...drawInline(c))));

function drawBlock(b: Block): HTMLElement {
  switch (b.t) {
    case 'p':
      return h('p', {}, ...drawInline(b.c));
    case 'h':
      // A chat answer is not a page: its headings start below the headings of the map.
      return h(b.level <= 2 ? 'h3' : 'h4', {}, ...drawInline(b.c));
    case 'code':
      return codeBlock(b);
    case 'list': {
      const items = b.items.map(listItem);
      return b.ordered ? h('ol', { start: b.start }, ...items) : h('ul', {}, ...items);
    }
    case 'quote':
      return h('blockquote', {}, ...b.c.map(drawBlock));
    case 'table':
      return h('div', { class: 'c-table' }, h('table', {},
        h('thead', {}, h('tr', {}, ...b.head.map((c) => h('th', {}, ...drawInline(c))))),
        h('tbody', {}, ...b.rows.map(tableRow))));
    case 'hr':
      return h('hr');
  }
}

/** The first paragraph goes into the item itself, so simple lists stay tight. */
function drawItem(item: Block[]): Node[] {
  const [first, ...rest] = item;
  if (first?.t !== 'p') return item.map(drawBlock);
  return [h('span', {}, ...drawInline(first.c)), ...rest.map(drawBlock)];
}

function drawInline(nodes: Inline[]): (Node | string)[] {
  return nodes.map((n) => {
    if (typeof n === 'string') return n;
    if (n.t === 'code') return h('code', {}, n.text);
    if (n.t !== 'link') return h(n.t === 'b' ? 'strong' : n.t === 'i' ? 'em' : 's', {}, ...drawInline(n.c));
    // Not clickable: the address was written by an AI. A web address is spelled out, to be read or copied.
    const web = /^https?:/i.test(n.url) && !(n.c.length === 1 && n.c[0] === n.url);
    return h('span', { class: 'c-link', title: n.url }, ...drawInline(n.c), web && ` (${n.url})`);
  });
}

const CHUNK_LINES = 100;

/** Pieces of 100 lines, each with the line break at its end. */
export function codeChunks(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  let lines = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
    if (++lines % CHUNK_LINES) continue;
    out.push(text.slice(from, i + 1));
    from = i + 1;
  }
  if (from < text.length || !out.length) out.push(text.slice(from));
  return out;
}

/** One element per piece: the browser lays out only the piece that changed, not thousands of lines again. */
function fillCode(code: HTMLElement, text: string): void {
  const chunks = codeChunks(text);
  chunks.forEach((chunk, i) => {
    const el = code.children[i];
    if (!el) code.append(h('span', {}, chunk));
    else if (el.textContent !== chunk) el.textContent = chunk;
  });
  while (code.children.length > chunks.length) code.lastElementChild!.remove();
}

function codeBlock(b: { lang: string; text: string }): HTMLElement {
  const code = h('code');
  fillCode(code, b.text);
  const copy = h('button', { type: 'button', class: 'c-copy', 'aria-label': 'Copy code' }, 'Copy');
  copy.addEventListener('click', async () => {
    const ok = await navigator.clipboard.writeText(code.textContent ?? '').then(() => true, () => false);
    copy.textContent = ok ? 'Copied' : 'Could not copy';
    setTimeout(() => (copy.textContent = 'Copy'), 1500);
  });
  return h('div', { class: 'c-code' }, h('div', { class: 'c-codehead' }, h('span', {}, b.lang || 'code'), copy), h('pre', { tabindex: 0 }, code));
}
