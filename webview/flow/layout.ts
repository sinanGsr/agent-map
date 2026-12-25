// Where everything goes. Pure: graph in, rectangles and lines out, so it is unit-tested.
// Three bands from top to bottom: database, backend, frontend. Each holds boxes, each box holds cards.
// How the lines run between them is in route.ts; here only the room for them is made.
import type { FlowEdge, FlowGraph, FlowNode, FlowOp, Lane } from '../../src/shared/flow';
import { route, STUB, toPath, type Row, type Span, type Spot, type Wire } from './route';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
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
export function cardSize(n: FlowNode): { w: number; h: number } {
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
        const id = `${lane}|${title}${n.kind === 'missing' ? '|missing' : ''}`;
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
  /** Size of the visible area. The width of the scene is chosen to fill it best. */
  view?: { w: number; h: number };
}

/** Try a few widths and keep the one that can be shown largest. */
export function layout(graph: FlowGraph, opts: LayoutOptions): Scene {
  const view = opts.view ?? { w: 1200, h: 800 };
  const parts = prepare(graph, opts);
  let best: Scene | undefined;
  let top = 0;
  for (const spread of [1.6, 2.6, 4, 6, 9]) {
    const scene = arrange(parts, opts, spread);
    const zoom = Math.min(view.w / scene.w, view.h / scene.h);
    if (!best || zoom > top * 1.02) {
      best = scene;
      top = zoom;
    }
  }
  return best!;
}

interface Parts {
  /** Between boxes. */
  gap: number;
  boxes: Box[];
  links: Link[];
  /** Links between whole boxes, only the ones the overview draws when it is simplified. */
  pulls: { from: string; to: string; weight: number }[];
}

/** Everything that does not depend on the width. */
function prepare(graph: FlowGraph, opts: LayoutOptions): Parts {
  const tables = graph.nodes.filter((n) => n.lane === 'db').length;
  const boxes: Box[] = [];
  const boxOf = new Map<string, string>();
  for (const { id, title, members } of groupNodes(graph.nodes, opts.fold && !!opts.merge, !opts.fold && tables <= ONE_BOX_TABLES).values()) {
    const { lane } = members[0];
    let size: { w: number; h: number } = FOLDED[lane];
    if (!opts.fold) {
      const s = cell(members);
      const cols = columns(lane, members.length, s);
      const lines = Math.ceil(members.length / cols);
      size = { w: cols * s.w + (cols - 1) * GAP[lane] + 2 * PAD, h: lines * s.h + (lines - 1) * LINE_GAP[lane] + HEAD + PAD };
    }
    boxes.push({ id, lane, title, members, x: 0, y: 0, row: 0, ...size });
    for (const n of members) boxOf.set(n.id, id);
  }
  const links = foldLinks(graph.edges, (id) => (opts.fold ? boxOf.get(id) : boxOf.has(id) ? id : undefined));
  const between = boxLinks(links, boxOf);
  const pulls = (links.length > FEW_LINES ? strongest(between) : between).map((l) => ({ from: l.from, to: l.to, weight: 1 + Math.log2(l.count) }));
  return { boxes, links, pulls, gap: opts.fold ? FOLD_GAP : BOX_GAP };
}

function arrange({ boxes: all, links, pulls, gap }: Parts, opts: LayoutOptions, spread: number): Scene {
  const boxes = all.map((b) => ({ ...b, members: [...b.members] }));
  const area = boxes.reduce((s, b) => s + (b.w + gap) * (b.h + gap), 0);
  const width = Math.max(640, ...boxes.map((b) => b.w), Math.sqrt(area * spread));
  const lineup = inRows(boxes, pulls, width, gap, opts.fold);
  sortRows(lineup, pulls, width, gap);

  // Cards: towards what they are linked to. Column by column, so that the order also holds in the second line.
  const cards = new Map<string, Card>();
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const boxOf = new Map(boxes.flatMap((b) => [[b.id, b] as const, ...b.members.map((n) => [n.id, b] as const)]));
  if (opts.fold) for (const b of boxes) cards.set(b.id, { id: b.id, lane: b.lane, members: b.members, title: b.title, x: b.x, y: 0, w: b.w, h: b.h });
  else {
    const sum = new Map<string, [number, number]>();
    const add = (id: string, x: number) => {
      const s = sum.get(id) ?? [0, 0];
      sum.set(id, [s[0] + x, s[1] + 1]);
    };
    for (const l of links) {
      const [a, b] = [boxOf.get(l.from)!, boxOf.get(l.to)!];
      if (l.kind === 'nav' || a === b) continue;
      add(l.from, b.x + b.w / 2);
      add(l.to, a.x + a.w / 2);
    }
    for (const b of boxes) {
      const want = (n: FlowNode) => (sum.has(n.id) ? sum.get(n.id)![0] / sum.get(n.id)![1] : 1e9);
      const sorted = b.members.map((n) => [want(n), n] as const).sort((m, n) => m[0] - n[0]).map((m) => m[1]);
      const cols = columns(b.lane, sorted.length, cell(sorted));
      let next = 0;
      for (let c = 0; c < cols; c++) for (let i = c; i < sorted.length; i += cols) b.members[i] = sorted[next++];
      for (const node of b.members) cards.set(node.id, { id: node.id, lane: b.lane, node, title: node.label, x: 0, y: 0, ...cardSize(node) });
    }
  }

  const scene: Scene = { x: 0, y: 0, w: width + 2 * BAND_PAD, h: 0, bands: [], boxes, cards: [...cards.values()], links, rows: [], fold: opts.fold };
  // The lines need no y to find their way, so: ask how many run in each channel, then make room for them.
  stack(scene, lineup, [], opts);
  placeCards(byId, cards, opts.fold);
  const main = mainLinks(scene);
  const room: number[] = [];
  const need = (tracks: number[], pitch: number) => tracks.forEach((n, i) => (room[i] = Math.max(room[i] ?? 0, Math.min(MAX_CHANNEL, n * pitch))));
  if (main) need(route(scene.rows, boxSpots(scene), main.map(wire), { pitch: PITCH.main, dry: true }).tracks, PITCH.main);
  if (!main || !opts.fold) {
    const lines = links.length > MANY_LINES ? [] : links;
    need(route(scene.rows, cardSpots(scene), lines.map(wire), { pitch: opts.fold ? PITCH.main : PITCH.detail, dry: true }).tracks, opts.fold ? PITCH.main : PITCH.detail);
  }
  stack(scene, lineup, room, opts);
  placeCards(byId, cards, opts.fold);
  return scene;
}
/** With more lines than this the channels are full anyway: counting tracks would only take time. */
const MANY_LINES = 4000;

/** Cards of a box sit in a grid of equal cells, as big as its biggest card. */
function cell(members: FlowNode[]): { w: number; h: number } {
  const sizes = members.map(cardSize);
  return { w: Math.max(...sizes.map((s) => s.w)), h: Math.max(...sizes.map((s) => s.h)) };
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
    near.set(a, [...(near.get(a) ?? []), { box: b, weight: p.weight }]);
    near.set(b, [...(near.get(b) ?? []), { box: a, weight: p.weight }]);
  }
  const center = (b: Box) => b.x + b.w / 2;
  const spread = (row: Box[]) => {
    let x = BAND_PAD + (width - row.reduce((s, b) => s + b.w, 0) - (row.length - 1) * gap) / 2;
    for (const b of row) {
      b.x = x;
      x += b.w + gap;
    }
  };
  const length = (list: Box[]) => list.reduce((s, b) => s + (near.get(b) ?? []).reduce((t, n) => t + n.weight * Math.abs(center(n.box) - center(b)), 0), 0);
  rows.forEach(spread);
  const all = rows.flat();
  let best = rows.map((r) => [...r]);
  let least = length(all);
  for (let round = 0; round < 10; round++) {
    for (const row of round % 2 ? [...rows].reverse() : rows) {
      const want = new Map(row.map((b) => {
        const n = near.get(b);
        return [b, n ? n.reduce((s, e) => s + e.weight * center(e.box), 0) / n.reduce((s, e) => s + e.weight, 0) : center(b)];
      }));
      row.sort((a, b) => want.get(a)! - want.get(b)!);
      spread(row);
    }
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
    if (!mine.length && !opts.keepEmpty) continue;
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

function placeCards(boxes: Map<string, Box>, cards: Map<string, Card>, fold: boolean): void {
  for (const b of boxes.values()) {
    if (fold) {
      Object.assign(cards.get(b.id)!, { x: b.x, y: b.y });
      continue;
    }
    const s = cell(b.members);
    const cols = columns(b.lane, b.members.length, s);
    b.members.forEach((n, i) => {
      const c = cards.get(n.id)!;
      c.x = b.x + PAD + (i % cols) * (s.w + GAP[b.lane]) + (s.w - c.w) / 2;
      c.y = b.y + HEAD + Math.floor(i / cols) * (s.h + LINE_GAP[b.lane]);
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
  const main = mainLinks(scene);
  return main && draw(scene, boxSpots(scene), main, PITCH.main);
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

export function curves(scene: Scene): Curve[] {
  return draw(scene, cardSpots(scene), scene.links, scene.fold ? PITCH.main : PITCH.detail);
}

function draw(scene: Scene, spots: Map<string, Spot>, links: Link[], pitch: number): Curve[] {
  const { paths } = route(scene.rows, spots, links.map(wire), { pitch });
  return links.map((link, i) => {
    const d = toPath(paths[i], pitch);
    if (link.kind === 'nav') return { link, d, startArrow: false, endArrow: true };
    // The database side is always the upper one. Read: data comes down. Write: data goes up.
    return { link, d, startArrow: link.op !== 'read', endArrow: link.op !== 'write' };
  });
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
    const s = cell(b.members);
    const cols = columns(b.lane, b.members.length, s);
    const gap = GAP[b.lane];
    const gutters = [...Array(cols + 1)].map((_, k): Span => {
      const right = b.x + PAD + k * (s.w + gap); // left edge of column k
      return k === 0 ? [b.x, right] : k === cols ? [right - gap, b.x + b.w] : [right - gap, right];
    });
    b.members.forEach((n, i) => {
      const c = cards.get(n.id)!;
      // Routes are a list of thin cards: always from the side, like pins of a chip.
      const list = b.lane === 'be';
      const line = Math.floor(i / cols);
      out.set(n.id, {
        id: n.id, x: c.x, y: c.y, w: c.w, h: c.h, row: b.row,
        inner: {
          box: b.id, col: i % cols, line, gutters, gapBelow: LINE_GAP[b.lane], top: b.y + HEAD, pitch: s.h + LINE_GAP[b.lane],
          openTop: !list && line === 0, openBottom: !list && i + cols >= b.members.length,
        },
      });
    });
  }
  return out;
}
