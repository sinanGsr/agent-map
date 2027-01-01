// Where everything goes. Pure: graph in, rectangles and lines out, so it is unit-tested.
// Three bands from top to bottom: database, backend, frontend. Each holds boxes, each box holds cards.
// How the lines run between them is in route.ts; here only the room for them is made.
import type { FlowEdge, FlowGraph, FlowNode, FlowOp, Lane } from '../../src/shared/flow';
import { planRoute, STUB, toPath, type Plan, type Pt, type Row, type Span, type Spot, type Wire } from './route';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
type Size = Pick<Rect, 'w' | 'h'>;
export interface Card extends Rect {
  id: string;
  lane: Lane;
  /** Exactly one of the two: a single node, or a whole box folded into one card. */
  node?: FlowNode;
  members?: FlowNode[];
  title: string;
}
export interface Box extends Rect {
  id: string;
  lane: Lane;
  title: string;
  members: FlowNode[];
  /** Row of the scene the box stands in. */
  row: number;
  /** Some of its cards got a size of their own (`LayoutOptions.size`). */
  uneven?: boolean;
}
export interface Band extends Rect {
  lane: Lane;
  empty: boolean;
}
export interface Link {
  from: string;
  to: string;
  kind: FlowEdge['kind'];
  op: FlowOp;
  ai: boolean;
  /** How many edges this line stands for. */
  count: number;
}
export interface Scene extends Rect {
  bands: Band[];
  boxes: Box[];
  cards: Card[];
  links: Link[];
  /** For the lines: rows of boxes with the corridors through them. */
  rows: Row[];
  fold: boolean;
}

export const LANES: Lane[] = ['db', 'be', 'fe'];
/** Above this many nodes the overview folds boxes into single cards: a wall of 300 cards explains nothing. */
export const FOLD_ABOVE = 70;

/** A phone or browser window with a caption above it, a table with some of its columns, a route as one line. */
export function cardSize(n: FlowNode): Size {
  if (n.lane === 'be') return { w: 250, h: 30 };
  if (n.lane === 'db') return { w: 158, h: n.columns?.length ? 54 + 15 * Math.min(n.columns.length, SHOWN_COLUMNS + 1) : 62 };
  return n.device === 'phone' ? { w: 126, h: 248 } : { w: 214, h: 178 };
}
/** Columns listed on a table card; the rest is a "+3 more" line. */
export const SHOWN_COLUMNS = 4;
const FOLDED: Record<Lane, { w: number; h: number }> = { db: { w: 206, h: 88 }, be: { w: 206, h: 84 }, fe: { w: 226, h: 122 } };
const HEAD = 30;
/** Lines run through all of these gaps, so none of them may be too narrow for a line and an arrowhead. */
const GAP: Record<Lane, number> = { db: 22, be: 30, fe: 22 };
const LINE_GAP: Record<Lane, number> = { db: 18, be: 8, fe: 20 };
const PAD = 20;
/** Between boxes; wider in the overview, where the lines are thicker. */
const BOX_GAP = 34;
const FOLD_GAP = 46;
const BAND_PAD = 26;
const BAND_GAP = 40;
/** Above the first row of a band: its padding and half its name, which no line should run behind. */
const BAND_NAME = BAND_PAD + 16;
const EMPTY_H = 96;
/** Width kept free for the sentence in an empty band. */
const EMPTY_TEXT = 640;
/** Distance between parallel lines: whole boxes, single cards. */
const PITCH = { main: 13, detail: 7 };
/** More lines than fit in this height move closer together: the map must not become all channel. */
const MAX_CHANNEL = 230;

/** The overview shows at most this many boxes per band; focusing one shows its parts. */
const MAX_BOXES = 14;

/** Up to this many tables stay together in one box when every table is drawn. */
const ONE_BOX_TABLES = 24;

/** Box of every node. Calls without a backend never share a box with real routes. */
function groupNodes(nodes: FlowNode[], merge: boolean, single: boolean): Map<string, { id: string; title: string; members: FlowNode[] }> {
  const out = new Map<string, { id: string; title: string; members: FlowNode[] }>();
  for (const lane of LANES) {
    const group = (name: (n: FlowNode) => string) => {
      const map = new Map<string, { id: string; title: string; members: FlowNode[] }>();
      for (const n of nodes) {
        if (n.lane !== lane) continue;
        const title = name(n);
        const id = `${lane}|${title}${n.kind === 'missing' || n.kind === 'api' ? `|${n.kind}` : ''}`;
        const box = map.get(id);
        if (box) box.members.push(n);
        else map.set(id, { id, title, members: [n] });
      }
      return map;
    };
    // A few tables are one thing to look at, whatever engines or topics they belong to.
    const oneBox = lane === 'db' && single;
    const engines = oneBox ? [...new Set(nodes.filter((n) => n.lane === 'db').map((n) => n.sub).filter(Boolean))].join(' + ') : '';
    let map = group((n) => (oneBox ? engines || 'Tables' : n.group));
    if (merge && map.size > MAX_BOXES) {
      const top = (n: FlowNode) => n.group.split(' · ')[0]; // "Admin · Listings" -> "Admin"
      map = group(top);
      if (map.size > MAX_BOXES) {
        const keep = new Set([...map.values()].sort((a, b) => b.members.length - a.members.length).slice(0, MAX_BOXES - 1).map((b) => b.title));
        map = group((n) => (keep.has(top(n)) ? top(n) : 'Other'));
      }
    }
    for (const [id, box] of map) out.set(id, box);
  }
  return out;
}

export interface LayoutOptions {
  /** Draw every box as one card. */
  fold: boolean;
  /** With fold: join small boxes until the overview is readable. */
  merge?: boolean;
  /** Draw bands without content too, so the user sees what was not found. */
  keepEmpty: boolean;
  /** Except these. */
  leaveOut?: Lane[];
  /** Size of the visible area. The width of the scene is chosen to fill it best. */
  view?: { w: number; h: number };
  /** Cards with a size of their own, e.g. bigger because there is more to say. undefined: the usual size. */
  size?: (n: FlowNode) => Size | undefined;
}

/** Try a few widths and keep the one that can be shown largest. */
export function layout(graph: FlowGraph, opts: LayoutOptions): Scene {
  const view = opts.view ?? { w: 1200, h: 800 };
  const parts = prepare(graph, opts);
  let best: Draft | undefined;
  for (const spread of [1.6, 2.6, 4, 6, 9]) {
    const next = draft(parts, opts, view, spread);
    if (!best) {
      best = next;
      continue;
    }
    // Routing the lines is the expensive part, and mostly the winner is clear without it.
    if (!decided(best, next)) finish(best, parts, opts, view);
    if (!decided(best, next)) finish(next, parts, opts, view);
    if (next.least > best.most * CLEARLY) best = next;
  }
  finish(best!, parts, opts, view);
  return best!.scene;
}
/** A wider map has to be this much better: small gains are not worth the longer ways. */
const CLEARLY = 1.02;

/** One width tried out: the boxes have their place, cards and lines may still be missing. */
interface Draft {
  scene: Scene;
  lineup: Box[][];
  /** The zoom at which all of it is visible lies between these two; they are equal once it is finished. */
  least: number;
  most: number;
  finished: boolean;
}

const decided = (best: Draft, next: Draft) => next.least > best.most * CLEARLY || next.most <= best.least * CLEARLY;

interface Parts {
  /** Between boxes. */
  gap: number;
  boxes: Box[];
  links: Link[];
  /** The lines of the simplified overview, null when it is not needed. */
  main: Link[] | null;
  /** Links between whole boxes, only the ones the overview draws when it is simplified. */
  pulls: { from: string; to: string; weight: number }[];
  size: (n: FlowNode) => Size;
}

/** Everything that does not depend on the width. */
function prepare(graph: FlowGraph, opts: LayoutOptions): Parts {
  const tables = graph.nodes.filter((n) => n.lane === 'db').length;
  const boxes: Box[] = [];
  const boxOf = new Map<string, string>();
  // Asked once per card: the caller may have to compare texts to know.
  const own = new Map<FlowNode, Size>();
  if (opts.size && !opts.fold) {
    for (const n of graph.nodes) {
      const s = opts.size(n);
      if (s) own.set(n, s);
    }
  }
  const sizeOf = (n: FlowNode) => own.get(n) ?? cardSize(n);
  for (const { id, title, members } of groupNodes(graph.nodes, opts.fold && !!opts.merge, !opts.fold && tables <= ONE_BOX_TABLES).values()) {
    const { lane } = members[0];
    const uneven = members.some((n) => own.has(n));
    let size: Size = FOLDED[lane];
    if (!opts.fold) {
      const { ws, hs } = grid({ lane, members, uneven }, sizeOf);
      size = { w: sum(ws) + (ws.length - 1) * GAP[lane] + 2 * PAD, h: sum(hs) + (hs.length - 1) * LINE_GAP[lane] + HEAD + PAD };
    }
    boxes.push({ id, lane, title, members, x: 0, y: 0, row: 0, ...size, ...(uneven && { uneven }) });
    for (const n of members) boxOf.set(n.id, id);
  }
  const links = foldLinks(graph.edges, (id) => (opts.fold ? boxOf.get(id) : boxOf.has(id) ? id : undefined));
  const between = boxLinks(links, boxOf);
  const main = links.length > FEW_LINES ? strongest(between) : null;
  const pulls = (main ?? between).map((l) => ({ from: l.from, to: l.to, weight: 1 + Math.log2(l.count) }));
  return { boxes, links, main, pulls, size: sizeOf, gap: opts.fold ? FOLD_GAP : BOX_GAP };
}

function draft(parts: Parts, opts: LayoutOptions, view: { w: number; h: number }, spread: number): Draft {
  const { pulls, gap } = parts;
  const boxes = parts.boxes.map((b) => ({ ...b, members: [...b.members] }));
  const area = boxes.reduce((s, b) => s + (b.w + gap) * (b.h + gap), 0);
  const width = boxes.reduce((m, b) => Math.max(m, b.w), Math.max(640, Math.sqrt(area * spread)));
  const lineup = inRows(boxes, pulls, width, gap, opts.fold);
  sortRows(lineup, pulls, width, gap);
  const scene: Scene = { x: 0, y: 0, w: width + 2 * BAND_PAD, h: 0, bands: [], boxes, cards: [], links: parts.links, rows: [], fold: opts.fold };
  // Every channel as high as it can get, then as low as it can get.
  stack(scene, lineup, new Array(lineup.length + LANES.length + 1).fill(MAX_CHANNEL), opts);
  const least = zoomOf(scene, view);
  stack(scene, lineup, [], opts);
  return { scene, lineup, least, most: zoomOf(scene, view), finished: false };
}

const zoomOf = (scene: Scene, view: { w: number; h: number }) => Math.min(view.w / scene.w, view.h / scene.h);

/** Cards, and channels with exactly the room their lines need. */
function finish(draft: Draft, { links, main: mainOnes, size }: Parts, opts: LayoutOptions, view: { w: number; h: number }): void {
  if (draft.finished) return;
  const { scene, lineup } = draft;
  const { boxes } = scene;
  const cards = makeCards(scene, size);
  scene.cards = [...cards.values()];
  // The lines need no y to find their way, so: ask how many run in each channel, then make room for them.
  placeCards(boxes, cards, opts.fold);
  const room: number[] = [];
  const need = ({ plan, pitch }: Lines) => plan.tracks.forEach((n, i) => (room[i] = Math.max(room[i] ?? 0, Math.min(MAX_CHANNEL, n * pitch))));
  const main = mainPlan(scene, mainOnes);
  if (main) need(main);
  if ((!main || !opts.fold) && links.length <= MANY_LINES) need(cardPlan(scene));
  stack(scene, lineup, room, opts);
  placeCards(boxes, cards, opts.fold);
  draft.least = draft.most = zoomOf(scene, view);
  draft.finished = true;
}
/** With more lines than this the channels are full anyway: counting tracks would only take time. */
const MANY_LINES = 4000;

/** Cards without a place yet; the boxes get their members in the order they will be drawn. */
function makeCards({ boxes, links, fold }: Scene, size: Parts['size']): Map<string, Card> {
  const cards = new Map<string, Card>();
  if (fold) {
    for (const b of boxes) cards.set(b.id, { id: b.id, lane: b.lane, members: b.members, title: b.title, x: b.x, y: 0, w: b.w, h: b.h });
    return cards;
  }
  // Towards what they are linked to. Column by column, so that the order also holds in the second line.
  const pulled = new Map<string, { box: Box; sum: number; n: number }>();
  for (const box of boxes) for (const n of box.members) pulled.set(n.id, { box, sum: 0, n: 0 });
  for (const l of links) {
    if (l.kind === 'nav') continue;
    const [a, b] = [pulled.get(l.from)!, pulled.get(l.to)!];
    if (a.box === b.box) continue;
    a.sum += b.box.x + b.box.w / 2;
    b.sum += a.box.x + a.box.w / 2;
    a.n++;
    b.n++;
  }
  const want = (n: FlowNode) => {
    const p = pulled.get(n.id)!;
    return p.n ? p.sum / p.n : 1e9;
  };
  for (const b of boxes) {
    const sorted = b.members.map((n) => [want(n), n] as const).sort((m, n) => m[0] - n[0]).map((m) => m[1]);
    const cols = columns(b.lane, sorted.length, cell(sorted, size));
    let next = 0;
    for (let c = 0; c < cols; c++) for (let i = c; i < sorted.length; i += cols) b.members[i] = sorted[next++];
    for (const node of b.members) cards.set(node.id, { id: node.id, lane: b.lane, node, title: node.label, x: 0, y: 0, ...size(node) });
  }
  return cards;
}

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

/** Widths of the columns and heights of the lines of a box. */
interface Grid {
  ws: number[];
  hs: number[];
}

/**
 * Cards of a box sit in a grid of equal cells, as big as its biggest card. Not in an uneven box: next to one
 * card three times as high as the others, equal cells would be mostly air. There the biggest cards count, as
 * if each were in a line and a column of its own. That fits in whatever order the cards get later on, and
 * exactly when there is only one line or column.
 */
function grid({ lane, members, uneven }: Pick<Box, 'lane' | 'members' | 'uneven'>, size: (n: FlowNode) => Size): Grid {
  const s = cell(members, size);
  const cols = columns(lane, members.length, s);
  const lines = Math.ceil(members.length / cols);
  if (!uneven) return { ws: new Array(cols).fill(s.w), hs: new Array(lines).fill(s.h) };
  const biggest = (list: number[], count: number) => list.sort((a, b) => b - a).slice(0, count);
  return { ws: biggest(members.map((n) => size(n).w), cols), hs: biggest(members.map((n) => size(n).h), lines) };
}

/** Where columns and lines begin, counted from the first card, once the cards have their order. */
function gridPlaces(b: Box, size: (n: FlowNode) => Size): Grid & { xs: number[]; ys: number[] } {
  const { ws, hs } = grid(b, size);
  if (b.uneven) {
    ws.fill(0);
    hs.fill(0);
    b.members.forEach((n, i) => {
      const [s, col, line] = [size(n), i % ws.length, Math.floor(i / ws.length)];
      ws[col] = Math.max(ws[col], s.w);
      hs[line] = Math.max(hs[line], s.h);
    });
  }
  const starts = (list: number[], gap: number) => {
    let at = 0;
    return list.map((v) => (at += v + gap) - v - gap);
  };
  return { ws, hs, xs: starts(ws, GAP[b.lane]), ys: starts(hs, LINE_GAP[b.lane]) };
}

function cell(members: FlowNode[], size: (n: FlowNode) => Size): Size {
  const most = { w: 0, h: 0 };
  for (const n of members) {
    const s = size(n);
    most.w = Math.max(most.w, s.w);
    most.h = Math.max(most.h, s.h);
  }
  return most;
}

function columns(lane: Lane, n: number, s: { w: number; h: number }): number {
  if (lane === 'be') return Math.ceil(n / 8);
  if (lane === 'db') {
    const most = Math.max(9, Math.ceil(Math.sqrt(n * 2))); // hundreds of tables: a wide block, not a tower
    return Math.ceil(n / Math.ceil(n / most)); // even rows, no single leftover
  }
  return Math.min(n, Math.max(3, Math.ceil(Math.sqrt((n * 2.2 * s.h) / s.w))));
}

type Pull = Parts['pulls'][number];

/** Which box stands in which row. Boxes with nothing to do on one side of the band stand on the other side. */
function inRows(boxes: Box[], pulls: Pull[], width: number, gap: number, fold: boolean): Box[][] {
  const up = new Set(pulls.map((p) => p.from));
  const weight = new Map<string, number>();
  for (const p of pulls) for (const id of [p.from, p.to]) weight.set(id, (weight.get(id) ?? 0) + p.weight);
  const w = (b: Box) => weight.get(b.id) ?? 0;
  const out: Box[][] = [];
  for (const lane of LANES) {
    const mine = boxes.filter((b) => b.lane === lane);
    mine.sort((a, b) =>
      // Unfolded boxes differ a lot in height; similar ones side by side waste the least room.
      (fold ? 0 : b.h - a.h) ||
      (lane === 'be' ? Number(up.has(b.id)) - Number(up.has(a.id)) : 0) ||
      (lane === 'db' ? w(a) - w(b) : w(b) - w(a)) || b.members.length - a.members.length || a.title.localeCompare(b.title));
    const fill = (cap: number) => {
      const rows: Box[][] = [];
      let x = Infinity;
      for (const b of mine) {
        if (x + b.w > cap + 0.5) {
          rows.push([]);
          x = 0;
        }
        rows[rows.length - 1].push(b);
        x += b.w + gap;
      }
      return rows;
    };
    // As few rows as possible, but about equally long: no lonely box in the last one.
    let rows = fill(width);
    for (let cap = width * 0.95; rows.length > 1 && cap > width * 0.4; cap *= 0.95) {
      const tighter = fill(cap);
      if (tighter.length > rows.length) break;
      rows = tighter;
    }
    out.push(...rows);
  }
  return out;
}

/** Order inside the rows: sweeps up and down pull linked boxes above each other, then swaps finish the job. */
function sortRows(rows: Box[][], pulls: Pull[], width: number, gap: number): void {
  const byId = new Map(rows.flat().map((b) => [b.id, b]));
  const near = new Map<Box, { box: Box; weight: number }[]>();
  for (const p of pulls) {
    const [a, b] = [byId.get(p.from)!, byId.get(p.to)!];
    if (!near.has(a)) near.set(a, []);
    if (!near.has(b)) near.set(b, []);
    near.get(a)!.push({ box: b, weight: p.weight });
    near.get(b)!.push({ box: a, weight: p.weight });
  }
  const center = (b: Box) => b.x + b.w / 2;
  const spread = (row: Box[]) => {
    let x = BAND_PAD + (width - row.reduce((s, b) => s + b.w, 0) - (row.length - 1) * gap) / 2;
    for (const b of row) {
      b.x = x;
      x += b.w + gap;
    }
  };
  const length = (list: Box[]) => {
    let sum = 0;
    for (const b of list) {
      const x = center(b);
      let mine = 0;
      for (const n of near.get(b) ?? []) mine += n.weight * Math.abs(center(n.box) - x);
      sum += mine;
    }
    return sum;
  };
  /** The middle of what a box is linked to. */
  const middle = (b: Box) => {
    let sum = 0;
    let weight = 0;
    for (const n of near.get(b) ?? []) {
      sum += n.weight * center(n.box);
      weight += n.weight;
    }
    return weight ? sum / weight : center(b);
  };
  rows.forEach(spread);
  const all = rows.flat();
  let best = rows.map((r) => [...r]);
  let least = length(all);
  for (let round = 0; round < 10; round++) {
    let moved = false;
    for (const row of round % 2 ? [...rows].reverse() : rows) {
      const wanted = row.map((box) => ({ box, x: middle(box) })).sort((a, b) => a.x - b.x);
      if (wanted.every(({ box }, i) => box === row[i])) continue;
      wanted.forEach(({ box }, i) => (row[i] = box));
      spread(row);
      moved = true;
    }
    // Every row is content with the others as they stand, so another round would change nothing.
    if (!moved) break;
    const now = length(all);
    if (now < least) [best, least] = [rows.map((r) => [...r]), now];
  }
  rows.forEach((row, i) => {
    row.splice(0, row.length, ...best[i]);
    spread(row);
  });
  if (all.length > 60) return;
  for (let round = 0, better = true; better && round < 5; round++) {
    better = false;
    for (const row of rows) for (let i = 0; i < row.length; i++) for (let j = i + 1; j < row.length; j++) {
      const before = length(row);
      [row[i], row[j]] = [row[j], row[i]];
      spread(row);
      if (length(row) < before - 1) better = true;
      else {
        [row[i], row[j]] = [row[j], row[i]];
        spread(row);
      }
    }
  }
}

/** Heights: bands, rows, and between them channels as high as their lines need. */
function stack(scene: Scene, lineup: Box[][], room: number[], opts: LayoutOptions): void {
  const { w } = scene;
  scene.bands = [];
  scene.rows = [];
  const lane = (l: Lane) => lineup.filter((r) => r[0].lane === l);
  const channel = (min: number, below = STUB) => {
    const n = room[scene.rows.length] ?? 0;
    return Math.max(min, n ? n + STUB + below + 6 : 0);
  };
  let y = 0;
  for (const l of LANES) {
    const mine = lane(l);
    if (!mine.length && (!opts.keepEmpty || opts.leaveOut?.includes(l))) continue;
    if (scene.bands.length) y += channel(BAND_GAP + 2 * BAND_PAD, BAND_NAME) - 2 * BAND_PAD;
    const top = y;
    y += BAND_PAD;
    mine.forEach((row, i) => {
      if (i) y += channel(BOX_GAP);
      const h = Math.max(...row.map((b) => b.h));
      for (const b of row) Object.assign(b, { y, row: scene.rows.length });
      const gutters: Span[] = row.slice(1).map((b, k): Span => [row[k].x + row[k].w, b.x]);
      const end = row[row.length - 1];
      // Beside the row: close to it, however wide the map is.
      scene.rows.push({ y, h, clear: i ? 0 : BAND_NAME, gutters: [[Math.max(0, row[0].x - 90), row[0].x], ...gutters, [end.x + end.w, Math.min(w, end.x + end.w + 90)]] });
      y += h;
    });
    if (!mine.length) {
      // The sentence in an empty band is an obstacle too.
      const side = Math.max(BAND_PAD, (w - EMPTY_TEXT) / 2);
      const h = EMPTY_H - 2 * BAND_PAD;
      scene.rows.push({ y, h, clear: BAND_NAME, gutters: [[Math.max(0, side - 90), side], [w - side, Math.min(w, w - side + 90)]] });
      y += h;
    }
    const last = l === 'fe' ? channel(BAND_PAD) : BAND_PAD;
    y += last;
    scene.bands.push({ lane: l, x: 0, y: top, w, h: y - top, empty: !mine.length });
  }
  scene.h = y;
}

function placeCards(boxes: Box[], cards: Map<string, Card>, fold: boolean): void {
  for (const b of boxes) {
    if (fold) {
      Object.assign(cards.get(b.id)!, { x: b.x, y: b.y });
      continue;
    }
    const { ws, xs, ys } = gridPlaces(b, (n) => cards.get(n.id)!);
    b.members.forEach((n, i) => {
      const c = cards.get(n.id)!;
      const col = i % ws.length;
      c.x = b.x + PAD + xs[col] + (ws[col] - c.w) / 2;
      c.y = b.y + HEAD + ys[Math.floor(i / ws.length)];
    });
  }
}

function foldLinks(edges: FlowEdge[], cardOf: (id: string) => string | undefined): Link[] {
  const out = new Map<string, Link>();
  for (const e of edges) {
    const from = cardOf(e.from);
    const to = cardOf(e.to);
    if (!from || !to || from === to) continue;
    const id = `${from}\n${to}\n${e.kind}`;
    const prev = out.get(id);
    if (!prev) out.set(id, { from, to, kind: e.kind, op: e.op, ai: e.source === 'ai', count: 1 });
    else {
      prev.count++;
      prev.ai &&= e.source === 'ai';
      if (prev.op !== e.op) prev.op = 'both';
    }
  }
  return [...out.values()];
}

// ---------- which part of the graph ----------

/**
 * Everything on the data path through the given nodes: from a screen up to its tables, from a table down
 * to its screens. It never turns around, so "Login" does not pull in every other screen using "users".
 * `context` are the screens next to it: shown, but without their own data.
 */
export function pathThrough(graph: FlowGraph, seeds: string[]): { path: Set<string>; context: Set<string> } {
  const up = new Map<string, string[]>();
  const down = new Map<string, string[]>();
  const push = (m: Map<string, string[]>, k: string, v: string) => (m.has(k) ? m.get(k)!.push(v) : m.set(k, [v]));
  const own = new Set(seeds);
  const path = new Set(seeds);
  const context = new Set<string>();
  for (const e of graph.edges) {
    if (e.kind === 'nav') {
      if (own.has(e.from)) context.add(e.to);
      // Who leads here is useful for one screen. For a whole group it is half the app.
      if (own.has(e.to) && seeds.length === 1) context.add(e.from);
    } else {
      push(up, e.from, e.to);
      push(down, e.to, e.from);
    }
  }
  for (const next of [up, down]) {
    const queue = [...seeds];
    const seen = new Set(seeds);
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      for (const n of next.get(id) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        path.add(n);
        queue.push(n);
      }
    }
  }
  return { path, context };
}

export function subgraph(graph: FlowGraph, seeds: string[]): FlowGraph {
  const { path, context } = pathThrough(graph, seeds);
  const own = new Set(seeds);
  const visible = (id: string) => path.has(id) || context.has(id);
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => visible(n.id)),
    edges: graph.edges.filter((e) =>
      e.kind === 'nav' ? visible(e.from) && visible(e.to) && (own.has(e.from) || own.has(e.to)) : path.has(e.from) && path.has(e.to)),
  };
}

// ---------- main lines ----------

/** With fewer lines than this there is nothing to simplify. */
const FEW_LINES = 24;

/**
 * The few lines that tell the story when zoomed out: whole boxes instead of single cards, and of those
 * only the strongest. Returns null when the scene is simple enough to draw every line.
 */
export function mainLines(scene: Scene): Curve[] | null {
  const main = mainPlan(scene);
  return main && draw(scene, () => main, main.links, boxSpots);
}

function mainLinks(scene: Scene): Link[] | null {
  if (scene.links.length <= FEW_LINES) return null;
  return strongest(boxLinks(scene.links, new Map(scene.boxes.flatMap((b) => [[b.id, b.id] as const, ...b.members.map((n) => [n.id, b.id] as const)]))));
}

function boxLinks(links: Link[], boxOf: Map<string, string>): Link[] {
  const merged = new Map<string, Link>();
  for (const l of links) {
    if (l.kind === 'nav') continue;
    // A folded link already names boxes.
    const from = boxOf.get(l.from) ?? l.from;
    const to = boxOf.get(l.to) ?? l.to;
    if (from === to) continue;
    const prev = merged.get(`${from}\n${to}`);
    if (!prev) merged.set(`${from}\n${to}`, { ...l, from, to });
    else {
      prev.count += l.count;
      prev.ai &&= l.ai;
      if (prev.op !== l.op) prev.op = 'both';
    }
  }
  return [...merged.values()];
}

/** Every box keeps one line up, to where most of its data is; a box nobody chose keeps its best user. */
function strongest(links: Link[]): Link[] {
  const sorted = [...links].sort((a, b) => b.count - a.count);
  const up = new Set<string>();
  const used = new Set<string>();
  const main = sorted.filter((l) => {
    if (up.has(l.from)) return false;
    up.add(l.from);
    used.add(l.to);
    return true;
  });
  for (const l of sorted) {
    if (used.has(l.to)) continue;
    used.add(l.to);
    main.push(l);
  }
  return main;
}

// ---------- lines ----------

export interface Curve {
  link: Link;
  d: string;
  /** Arrowheads. The path runs from the data side to the user of the data, or from screen to screen. */
  startArrow: boolean;
  endArrow: boolean;
}

/** The paths are worked out when `d` is read for the first time, so lines nobody draws cost nothing. */
export function curves(scene: Scene): Curve[] {
  return draw(scene, () => cardPlan(scene), scene.links, cardSpots);
}

function draw(scene: Scene, lines: () => Lines, links: Link[], spots: (s: Scene) => Map<string, Spot>): Curve[] {
  let path: ((i: number) => Pt[]) | undefined;
  return links.map((link, i) => {
    const nav = link.kind === 'nav';
    let d: string | undefined;
    return {
      link,
      get d() {
        path ??= lines().plan.at(scene.rows, spots(scene));
        return (d ??= toPath(path(i), lines().pitch));
      },
      // The database side is always the upper one. Read: data comes down. Write: data goes up.
      startArrow: !nav && link.op !== 'read',
      endArrow: nav || link.op !== 'write',
    };
  });
}

/** Lines with their way through the scene, all but the heights. */
interface Lines {
  links: Link[];
  plan: Plan;
  pitch: number;
}
/** The layout has to find the ways to know how much room they need. Kept, so that drawing starts from there. */
const planned = new WeakMap<Scene, { main?: Lines | null; cards?: Lines }>();

function plansOf(scene: Scene): { main?: Lines | null; cards?: Lines } {
  if (!planned.has(scene)) planned.set(scene, {});
  return planned.get(scene)!;
}

function mainPlan(scene: Scene, known?: Link[] | null): Lines | null {
  const plans = plansOf(scene);
  if (plans.main === undefined) {
    const links = known === undefined ? mainLinks(scene) : known;
    plans.main = links && { links, pitch: PITCH.main, plan: planRoute(scene.rows, boxSpots(scene), links.map(wire), PITCH.main) };
  }
  return plans.main;
}

function cardPlan(scene: Scene): Lines {
  const { links } = scene;
  const pitch = scene.fold ? PITCH.main : PITCH.detail;
  return (plansOf(scene).cards ??= { links, pitch, plan: planRoute(scene.rows, cardSpots(scene), links.map(wire), pitch) });
}

/** A line starts where the data is. */
function wire(l: Link): Wire {
  const colour = `${l.kind === 'nav' ? 'nav' : l.to.slice(0, 2)}${l.ai ? ' ai' : ''}`;
  return l.kind === 'nav' ? { from: l.from, to: l.to, kind: colour } : { from: l.to, to: l.from, kind: colour };
}

function boxSpots(scene: Scene): Map<string, Spot> {
  return new Map(scene.boxes.map((b) => [b.id, { id: b.id, x: b.x, y: b.y, w: b.w, h: b.h, row: b.row }]));
}

function cardSpots(scene: Scene): Map<string, Spot> {
  if (scene.fold) return boxSpots(scene);
  const cards = new Map(scene.cards.map((c) => [c.id, c]));
  const out = new Map<string, Spot>();
  for (const b of scene.boxes) {
    const { ws, hs, xs, ys } = gridPlaces(b, (n) => cards.get(n.id)!);
    const cols = ws.length;
    const gap = GAP[b.lane];
    const gutters = [...Array(cols + 1)].map((_, k): Span => {
      const right = b.x + PAD + (k < cols ? xs[k] : xs[k - 1] + ws[k - 1] + gap); // left edge of column k
      return k === 0 ? [b.x, right] : k === cols ? [right - gap, b.x + b.w] : [right - gap, right];
    });
    b.members.forEach((n, i) => {
      const c = cards.get(n.id)!;
      // Routes are a list of thin cards: always from the side, like pins of a chip.
      const list = b.lane === 'be';
      const line = Math.floor(i / cols);
      const pitch = hs[line] + LINE_GAP[b.lane];
      out.set(n.id, {
        id: n.id, x: c.x, y: c.y, w: c.w, h: c.h, row: b.row,
        inner: {
          box: b.id, col: i % cols, line, gutters, gapBelow: LINE_GAP[b.lane], pitch,
          // The router asks for the strip above and below the line of the card itself: with lines of
          // different heights, count from where the first line would be if all were like this one.
          top: b.y + HEAD + (ys[line] - line * pitch),
          openTop: !list && line === 0, openBottom: !list && i + cols >= b.members.length,
        },
      });
    });
  }
  return out;
}
