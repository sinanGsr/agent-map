// What the review of a file draws, worked out without a page: which lines are folded, where the changes are, and
// which part of a line changed.
import { diffRows, linesOf, type DiffRow } from '../../src/chat/textDiff';
import type { ChangedFile, ChangeText } from '../../src/shared/chat';
import { Highlighter, type Token, type TokenKind } from './highlight';

/** Unchanged lines that stay around a change. */
const CONTEXT = 3;
/** Shorter unchanged stretches are not worth a click. */
const SHORT = 8;

/** One line of the drawing: a row of the diff, or the rows from..to (exclusive) folded into one. */
export type Item = { row: number } | { from: number; to: number };
export interface Change {
  /** Rows, `to` exclusive. */
  from: number;
  to: number;
}
export interface Diff {
  rows: DiffRow[];
  changes: Change[];
  added: number;
  removed: number;
  /** Width of the longest line, in characters. */
  width: number;
  colours: { old: Highlighter; now: Highlighter };
  /** For a removed row the added one that replaces it, and the other way round. */
  partners: Map<number, number>;
}

export function readDiff(text: ChangeText, name: string): Diff {
  const [before, after] = [text.before ?? '', text.after ?? ''];
  const rows = diffRows(before, after);
  const changes = changesOf(rows);
  let [added, removed, width] = [0, 0, 0];
  for (const r of rows) {
    if (r.sign === '+') added++;
    else if (r.sign === '-') removed++;
    width = Math.max(width, widthOf(r.text));
  }
  return { rows, changes, added, removed, width, colours: { old: new Highlighter(linesOf(before), name), now: new Highlighter(linesOf(after), name) }, partners: partnersOf(rows, changes) };
}

/** Changed rows, taken together when only a line or two lie between them: they are read as one. */
export function changesOf(rows: DiffRow[]): Change[] {
  const changes: Change[] = [];
  rows.forEach((r, i) => {
    if (r.sign === ' ') return;
    const last = changes[changes.length - 1];
    if (last && i - last.to <= 2) last.to = i + 1;
    else changes.push({ from: i, to: i + 1 });
  });
  return changes;
}

/** `opened`: line numbers in the text before. A fold that holds one of them was opened by the user. */
export function itemsOf(diff: Pick<Diff, 'rows' | 'changes'>, opened: ReadonlySet<number>): Item[] {
  const { rows, changes } = diff;
  const items: Item[] = [];
  const plain = (from: number, to: number) => {
    for (let row = from; row < to; row++) items.push({ row });
  };
  let at = 0;
  for (const next of [...changes, { from: rows.length, to: rows.length }]) {
    // At the start and the end of the file only one side touches a change. Without any change all is shown.
    const from = at ? at + CONTEXT : 0;
    const to = next.from < rows.length ? next.from - CONTEXT : rows.length;
    const fold = changes.length > 0 && next.from - at > SHORT && !rows.slice(from, to).some((r) => opened.has(r.old!));
    if (fold) {
      plain(at, from);
      items.push({ from, to });
      plain(to, next.from);
    } else plain(at, next.from);
    plain(next.from, next.to);
    at = next.to;
  }
  return items;
}

/** The item that shows a row, folded or not. Items are in the order of the rows. */
export function itemOf(items: Item[], row: number): number {
  let low = 0;
  let high = items.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (firstRow(items[mid]) <= row) low = mid;
    else high = mid - 1;
  }
  return low;
}
export const firstRow = (item: Item): number => ('row' in item ? item.row : item.from);

/**
 * Where a row is in a newer version of the same change. The text before Claude's work stays the same, so its line
 * numbers are the fixed points; a new line is found by its distance to the one above it.
 */
export function sameRow(old: DiffRow[], row: number, rows: DiffRow[]): number {
  let above = row;
  while (above >= 0 && old[above]?.old === undefined) above--;
  const line = old[above]?.old;
  const at = line === undefined ? -1 : rows.findIndex((r) => r.old === line);
  return Math.max(0, Math.min(rows.length - 1, at + row - above));
}

/** The line to open in the editor: the first new one, or what follows when lines were only removed. */
export function firstChangedLine(diff: Pick<Diff, 'rows' | 'changes'>): number {
  const first = diff.changes[0];
  if (!first) return 1;
  let last = 1;
  for (let i = 0; i < diff.rows.length; i++) {
    const now = diff.rows[i].now;
    if (now === undefined) continue;
    last = now;
    if (i >= first.from) break;
  }
  return last;
}

/** The file to show after `id` left the list: the one that came after it, else the one before. */
export function nextFile(old: ChangedFile[], id: string, files: ChangedFile[]): string | null {
  const left = new Set(files.map((f) => f.id));
  const at = old.findIndex((f) => f.id === id);
  const near = [...old.slice(at + 1), ...old.slice(0, Math.max(0, at)).reverse()].find((f) => left.has(f.id));
  return near?.id ?? files[0]?.id ?? null;
}

// ---------- the changed part of a line ----------

/** Which removed line became which added one: in order, and only when they look alike. */
function partnersOf(rows: DiffRow[], changes: Change[]): Map<number, number> {
  const partners = new Map<number, number>();
  for (const { from, to } of changes) {
    for (let i = from; i < to; ) {
      const removed = i;
      while (i < to && rows[i].sign === '-') i++;
      let added = i;
      while (i < to && rows[i].sign === '+') i++;
      for (let r = removed; r < added && r - removed < 400; r++) {
        // A line may have been put in before it: look a few further.
        for (let a = added; a < Math.min(i, added + 6); a++) {
          if (!alike(rows[r].text, rows[a].text)) continue;
          partners.set(r, a).set(a, r);
          added = a + 1;
          break;
        }
        if (added >= i) break;
      }
      if (i < to && rows[i].sign === ' ') i++;
    }
  }
  return partners;
}

const piecesOf = (line: string): string[] => line.match(/[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu) ?? [];

/** At least half of the words are the same. */
function alike(a: string, b: string): boolean {
  if (a.length > 2000 || b.length > 2000) return false;
  const words = (s: string) => piecesOf(s).filter((p) => /[\p{L}\p{N}_$]/u.test(p));
  const [x, y] = [words(a), words(b)];
  if (!x.length || !y.length) return a.trim() === b.trim();
  const rest = new Map<string, number>();
  for (const w of y) rest.set(w, (rest.get(w) ?? 0) + 1);
  let same = 0;
  for (const w of x) {
    const n = rest.get(w) ?? 0;
    if (n) same++, rest.set(w, n - 1);
  }
  return same * 2 >= Math.min(x.length, y.length) && same * 3 >= Math.max(x.length, y.length);
}

export type Range = [from: number, to: number];
/** The characters that differ between two versions of a line, word by word. */
export function changedParts(a: string, b: string): { a: Range[]; b: Range[] } {
  const [x, y] = [piecesOf(a), piecesOf(b)];
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let [n, m] = [x.length, y.length];
  while (n > start && m > start && x[n - 1] === y[m - 1]) n--, m--;
  const [w, h] = [n - start, m - start];
  const keepX = new Set<number>();
  const keepY = new Set<number>();
  // Longest common part of what is left. Too large a table: the whole middle counts as changed.
  if (w * h <= 40_000) {
    const table = new Uint16Array((w + 1) * (h + 1));
    for (let i = w - 1; i >= 0; i--)
      for (let j = h - 1; j >= 0; j--)
        table[i * (h + 1) + j] = x[start + i] === y[start + j] ? table[(i + 1) * (h + 1) + j + 1] + 1 : Math.max(table[(i + 1) * (h + 1) + j], table[i * (h + 1) + j + 1]);
    for (let i = 0, j = 0; i < w && j < h; ) {
      if (x[start + i] === y[start + j]) keepX.add(start + i++), keepY.add(start + j++);
      else if (table[(i + 1) * (h + 1) + j] >= table[i * (h + 1) + j + 1]) i++;
      else j++;
    }
  }
  return { a: ranges(x, start, n, keepX), b: ranges(y, start, m, keepY) };
}
function ranges(pieces: string[], from: number, to: number, keep: Set<number>): Range[] {
  const out: Range[] = [];
  let at = 0;
  pieces.forEach((p, i) => {
    const end = at + p.length;
    // A lone space between two changed words belongs to them: one mark is calmer than two.
    const joins = keep.has(i) && !p.trim() && i + 1 < to && !keep.has(i + 1) && out[out.length - 1]?.[1] === at;
    if (i >= from && i < to && (!keep.has(i) || joins)) {
      const last = out[out.length - 1];
      if (last?.[1] === at) last[1] = end;
      else out.push([at, end]);
    }
    at = end;
  });
  return out;
}

export interface Piece {
  kind: TokenKind;
  text: string;
  changed: boolean;
}
/** The coloured text cut where a changed part begins or ends. */
export function cut(tokens: Token[], changed: Range[]): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  let r = 0;
  for (const { kind, text } of tokens) {
    for (let done = 0; done < text.length; ) {
      while (r < changed.length && changed[r][1] <= at) r++;
      const range = changed[r];
      const inside = !!range && range[0] <= at;
      const size = Math.min(text.length - done, range ? (inside ? range[1] : range[0]) - at : Infinity);
      out.push({ kind, text: text.slice(done, done + size), changed: inside });
      done += size;
      at += size;
    }
  }
  return out;
}

/** The pieces of one row, ready to draw. */
export function piecesOfRow(diff: Diff, row: number): Piece[] {
  const { rows, colours, partners } = diff;
  const r = rows[row];
  const tokens = r.sign === '-' ? colours.old.tokens(r.old! - 1) : colours.now.tokens(r.now! - 1);
  const other = partners.get(row);
  if (other === undefined) return cut(tokens, []);
  const parts = r.sign === '-' ? changedParts(r.text, rows[other].text).a : changedParts(rows[other].text, r.text).b;
  return cut(tokens, parts);
}

export const TAB = 4;
/** Columns a line takes in a font of equal widths. Chinese, Japanese, Korean and emoji take two. */
export function widthOf(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    width += c === 9 ? TAB - (width % TAB) : c >= 0x1100 && !(c >= 0xd800 && c < 0xe000) ? 2 : 1;
  }
  return width;
}
