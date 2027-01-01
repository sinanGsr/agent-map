// Cards of the close-up that are being changed: a route with the change in it, a table with its new columns.
// The layout needs the size of a card before the card exists, so the size is computed from what will be in it.
// Every height here has its twin in resources/closeup.css.
import type { Column, FlowNode } from '../../src/shared/flow';
import type { MapStep } from './agentQueue';
import { lineDiff, type DiffLine } from './chatModel';
import { h, type Child } from './dom';
import { cardSize } from './layout';
import { extraRoom } from './preview';

/** More would be reading code on the map; a click opens the file. */
const MAX_LINES = 7;
const MAX_COLUMNS = 10;
/** Longer lines are cut off at the edge anyway. */
const MAX_CHARS = 120;

const WIDTH = { route: 250, table: 220, code: 340 };
/** Border, padding, and the two lines of text. */
const ROUTE_H = 2 + 14 + 20 + 16;
/** Border, padding (the lid of the cylinder is in it), and the name. */
const TABLE_H = 2 + 34 + 16;
const ROW = 15;
/** Around the rows of the list of columns, and of the code. */
const LIST_H = 3;
const CODE_H = 6 + 8;

/** undefined: the usual size. That is every card without a change. A screen gets the height to show all of it. */
export function closeSize(n: FlowNode, edit: MapStep | undefined): { w: number; h: number } | undefined {
  if (!edit) return undefined;
  if (n.lane === 'fe') {
    const usual = cardSize(n);
    return { w: usual.w, h: usual.h + extraRoom(n) };
  }
  const { code, columns, more } = contentOf(n, edit);
  const rows = columns.length + (more ? 1 : 0);
  const base = n.lane === 'db' ? TABLE_H + (rows ? LIST_H + rows * ROW : 0) : ROUTE_H;
  return {
    w: code.length ? WIDTH.code : n.lane === 'db' ? WIDTH.table : WIDTH.route,
    h: base + (code.length ? CODE_H + code.length * ROW : 0),
  };
}

export function closeBody(n: FlowNode, edit: MapStep): Child[] {
  const { code, columns, more } = contentOf(n, edit);
  const excerpt = code.length > 0 && h('div', { class: 'code' }, ...code.map(codeLine));
  if (n.lane === 'db') {
    const list = columns.length > 0 && h('ul', {}, ...columns.map(columnRow), more > 0 && h('li', { class: 'more' }, `+${more} more`));
    return [h('b', {}, n.label), list, excerpt];
  }
  const method = n.kind === 'file' ? 'FILE' : (n.method ?? 'EXT');
  return [
    h('span', { class: 'route' }, h('em', { class: `m ${method}` }, method), h('b', {}, n.label)),
    h('span', { class: 'where' }, h('span', { class: 'file' }, n.kind === 'file' ? n.sub : (edit.file ?? n.file).split('/').pop()), ...counts(edit)),
    excerpt,
  ];
}

// ---------- what is in the card ----------

interface ShownColumn extends Column {
  touched: boolean;
}
interface Content {
  code: DiffLine[];
  columns: ShownColumn[];
  more: number;
}

function contentOf(n: FlowNode, edit: MapStep): Content {
  const diff = lineDiff(edit.before ?? '', edit.after ?? '');
  if (n.lane !== 'db') return { code: excerptOf(diff), columns: [], more: 0 };
  const all = n.columns ?? [];
  const { columns, touched } = pickColumns(all, diff);
  // The marked columns say it better than the code they come from.
  return { code: touched ? [] : excerptOf(diff), columns, more: all.length - columns.length };
}

/** "phone_number" in the database is often "phoneNumber" in the code. */
const plain = (name: string) => name.replace(/_/g, '').toLowerCase();

/**
 * Names a line gives to a column, not those it only mentions: in `org_id uuid REFERENCES orgs(id)` that is org_id.
 * `phone text`, `phone: text()`, `ADD COLUMN phone`, `table.string('phone')`, `addColumn('users', 'phone')`, `Column('phone')`
 */
function definedColumns(line: string): string[] {
  if (/\bDROP\b|\b(?:drop|remove)_?Column/i.test(line)) return [];
  const names = [/^\s*["'`[]?([\w$]+)/, /\.\w+\(\s*["'`](\w+)/, /add_?column\(\s*["'`]\w+["'`]\s*,\s*["'`](\w+)/i, /\bColumn\(\s*["'`](\w+)/].map((re) => re.exec(line)?.[1]);
  const added = [...line.matchAll(/\bADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?["`[]?(\w+)/gi)].map((m) => m[1]);
  return [...names, ...added].filter((n): n is string => !!n);
}

function pickColumns(all: Column[], diff: DiffLine[]): { columns: ShownColumn[]; touched: boolean } {
  const words = new Set(diff.filter((l) => l.sign === '+').flatMap((l) => definedColumns(l.text)).map(plain));
  const marked = all.map((c): ShownColumn => ({ ...c, touched: words.has(plain(c.name)) }));
  // Changed ones first, or a new column at the end of a long table would be hidden behind "+12 more".
  const shown = new Set([...marked.filter((c) => c.touched), ...marked.filter((c) => !c.touched)].slice(0, MAX_COLUMNS));
  return { columns: marked.filter((c) => shown.has(c)), touched: marked.some((c) => c.touched) };
}

/** The lines worth showing, moved to the left. Empty when the texts show no change (they are cut off, it may lie behind). */
function excerptOf(diff: DiffLine[]): DiffLine[] {
  const lines = diff.filter((l) => l.text.trim()).map((l) => ({ ...l, text: l.text.replace(/\t/g, '  ').trimEnd() }));
  const changed = lines.flatMap((l, i) => (l.sign === ' ' ? [] : [i]));
  if (!changed.length) return [];
  const added = changed.filter((i) => lines[i].sign === '+');
  const removed = changed.filter((i) => lines[i].sign === '-');
  // What is new matters more, but both sides of a big change should be seen.
  const fewRemoved = Math.min(removed.length, Math.max(Math.floor(MAX_LINES / 2), MAX_LINES - added.length));
  const context = lines.map((_, i) => i).filter((i) => lines[i].sign === ' ');
  const distance = (i: number) => Math.min(...changed.map((c) => Math.abs(c - i)));
  const near = context.map((i) => [distance(i), i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
  const picked = [...removed.slice(0, fewRemoved), ...added.slice(0, MAX_LINES - fewRemoved), ...near].slice(0, MAX_LINES);
  const out = picked.sort((a, b) => a - b).map((i) => lines[i]);
  const indent = Math.min(...out.map((l) => l.text.search(/\S/)));
  return out.map((l) => ({ sign: l.sign, text: l.text.slice(indent, indent + MAX_CHARS) }));
}

// ---------- drawing ----------

function counts({ added, removed, lines }: MapStep): Child[] {
  if (added || removed) return [!!added && h('i', { class: 'add' }, `+${added}`), !!removed && h('i', { class: 'del' }, `−${removed}`)];
  return [!!lines && h('i', {}, `${lines} line${lines === 1 ? '' : 's'} changed`)];
}

const columnRow = (c: ShownColumn) => h('li', { class: c.touched && 'touched' }, h('span', {}, c.name), c.type && h('small', {}, c.type));

const codeLine = (l: DiffLine) =>
  h('span', { class: l.sign === '+' ? 'add' : l.sign === '-' ? 'del' : 'same' }, h('i', {}, l.sign), l.text);
