// Lines like a metro map: vertical in the gutters between boxes, horizontal in the channels between
// rows, never under a card that is not their own end. Pure: spots and wires in, points out.
//
//   row 0   [ box ] | [ box ]        | = gutter, a vertical corridor through a row
//   channel ==================       = = tracks, one per net
//   row 1   [ box ] | [ box ]
//
// Wires that share an end form one "net": they leave that end (the hub) as one trunk, run along one
// track per channel and branch off where their other ends are. The x positions never depend on y, so
// the layout can ask for the number of tracks first and make the channels high enough.

export type Span = [number, number];
export interface Pt {
  x: number;
  y: number;
}
/** One row of boxes. Channel i lies above row i; the last channel lies below the last row. */
export interface Row {
  y: number;
  h: number;
  /** Free vertical corridors, left to right, the outer margins included. */
  gutters: Span[];
  /** Height above the row where no track may run: the name of the band stands there. */
  clear?: number;
}
/** Something a line can end at. */
export interface Spot {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  row: number;
  /** Only for cards inside a box; a whole box has none and is reached from above and below. */
  inner?: Inner;
}
export interface Inner {
  box: string;
  col: number;
  line: number;
  /** Nothing of the box lies between the card and the box edge. */
  openTop: boolean;
  openBottom: boolean;
  /** Free columns of the box: `gutters[col]` is left of the card, `gutters[col + 1]` right of it. */
  gutters: Span[];
  /** Height of the free strip under each line of cards. */
  gapBelow: number;
  /** Top of a line of cards, and the height of a line. */
  top: number;
  pitch: number;
}
export interface Wire {
  from: string;
  to: string;
  /** Wires of different kinds (colours) never share a track. */
  kind: string;
}
export interface Routed {
  /** Per wire, from `from` to `to`. */
  paths: Pt[][];
  /** Tracks needed per channel. */
  tracks: number[];
}
export interface RouteOptions {
  /** Wanted distance between parallel lines. */
  pitch: number;
  /** Only count tracks. */
  dry?: boolean;
}

/** Room at the ends of a channel: a short stub above, an arrowhead below. */
export const STUB = 12;

interface Net {
  hub: Spot;
  down: boolean;
  ends: Set<Spot>;
  /** Per channel: the x of every vertical that meets the track, from above and from below. */
  above: Map<number, number[]>;
  below: Map<number, number[]>;
  /** Per row passed: the gutter, later the exact x. */
  pass: Map<number, number>;
  y: Map<number, number>;
}
/** How a net reaches a spot: first the point at the card, then (from a gutter) the corner beside it. */
type Port = Pt[];

const mid = (s: { x: number; w: number }) => s.x + s.w / 2;
const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function route(rows: Row[], spots: Map<string, Spot>, wires: Wire[], opts: RouteOptions): Routed {
  const inside: number[] = [];
  const outside: number[] = [];
  wires.forEach((w, i) => {
    const a = spots.get(w.from)!;
    const b = spots.get(w.to)!;
    (a.inner && a.inner.box === b.inner?.box ? inside : outside).push(i);
  });
  const { nets, netOf } = makeNets(spots, wires, outside);
  const busy = rows.concat(rows.slice(0, 1)).map(() => new Taken(opts.pitch * 0.8));
  passRows(rows, nets, busy, opts.pitch);
  const withInner = new Set(inside.flatMap((i) => [wires[i].from, wires[i].to]));
  const ports = placePorts(nets, busy, withInner, opts.pitch);
  const tracks = placeTracks(rows, nets, opts.pitch);
  if (opts.dry) return { paths: [], tracks };

  const paths: Pt[][] = new Array(wires.length);
  for (const i of outside) {
    const net = netOf.get(i)!;
    const from = spots.get(wires[i].from)!;
    const end = net.hub === from ? spots.get(wires[i].to)! : from;
    const pts = trace(net, end, ports);
    paths[i] = tidy(net.hub === from ? pts : pts.reverse());
  }
  routeInside(spots, wires, inside, paths);
  return { paths, tracks };
}

// ---------- nets ----------

function makeNets(spots: Map<string, Spot>, wires: Wire[], which: number[]): { nets: Net[]; netOf: Map<number, Net> } {
  const degree = new Map<string, number>();
  for (const i of which) for (const id of [wires[i].from, wires[i].to]) degree.set(`${wires[i].kind}\n${id}`, (degree.get(`${wires[i].kind}\n${id}`) ?? 0) + 1);
  const nets = new Map<string, Net>();
  const netOf = new Map<number, Net>();
  for (const i of which) {
    const { from, to, kind } = wires[i];
    // The end with more lines is the hub: that is where a shared trunk saves the most.
    const hub = spots.get(degree.get(`${kind}\n${to}`)! >= degree.get(`${kind}\n${from}`)! ? to : from)!;
    const end = spots.get(hub.id === to ? from : to)!;
    const down = end.row >= hub.row; // same row: a U through the channel below
    const key = `${kind}\n${hub.id}\n${down}`;
    let net = nets.get(key);
    if (!net) nets.set(key, (net = { hub, down, ends: new Set(), above: new Map(), below: new Map(), pass: new Map(), y: new Map() }));
    net.ends.add(end);
    netOf.set(i, net);
  }
  return { nets: [...nets.values()], netOf };
}

const firstChannel = (n: Net) => (n.down ? n.hub.row + 1 : n.hub.row);
/** The channel an end is reached from: from above going down, from below going up or staying in the row. */
const channelOf = (n: Net, end: Spot) => (n.down && end.row > n.hub.row ? end.row : end.row + 1);

// ---------- through the rows ----------

/** Every net takes one gutter per row it has to pass: near where it is going, but not a crowded one. */
function passRows(rows: Row[], nets: Net[], busy: Taken[], pitch: number): void {
  const users = new Map<string, { net: Net; row: number; want: number }[]>();
  for (const net of nets) {
    const step = net.down ? 1 : -1;
    const last = [...net.ends].reduce((m, e) => (net.down ? Math.max(m, channelOf(net, e)) : Math.min(m, channelOf(net, e))), firstChannel(net));
    let x = mid(net.hub);
    for (let ch = firstChannel(net); ch !== last; ch += step) {
      const row = net.down ? ch : ch - 1;
      const here = [x];
      const later: number[] = [];
      for (const e of net.ends) {
        const c = channelOf(net, e);
        if (c === ch) here.push(mid(e));
        else if (net.down ? c > ch : c < ch) later.push(mid(e));
      }
      const [lo, hi] = [Math.min(...here), Math.max(...here)];
      const [lo2, hi2] = [Math.min(...later), Math.max(...later)];
      const off = (v: number, a: number, b: number) => Math.max(0, a - v, v - b);
      let best = 0;
      let cost = Infinity;
      rows[row].gutters.forEach(([a, b], g) => {
        const v = (a + b) / 2;
        const load = users.get(`${row}\n${g}`)?.length ?? 0;
        const room = Math.max(1, Math.floor((b - a) / pitch) - 1);
        // Inside the span of a line that is there anyway, a gutter costs nothing extra.
        const c = off(v, lo, hi) + off(v, lo2, hi2) + Math.abs(v - x) * 0.05 + load * 8 + (load >= room ? 150 * (load - room + 1) : 0);
        if (c < cost) [best, cost] = [g, c];
      });
      const [a, b] = rows[row].gutters[best];
      push(users, `${row}\n${best}`, { net, row, want: mean(later) });
      net.pass.set(row, best);
      x = (a + b) / 2;
    }
  }
  // Row by row from the top, so that a line that goes on in the next row can go on straight.
  const inOrder = [...users].map(([key, list]) => ({ row: Number(key.split('\n')[0]), g: Number(key.split('\n')[1]), list })).sort((a, b) => a.row - b.row);
  for (const { row, g, list } of inOrder) {
    const [a, b] = rows[row].gutters[g];
    list.sort((m, n) => m.want - n.want);
    const gap = Math.min(pitch, (b - a) / (list.length + 1));
    const edge = Math.min(pitch, (b - a) / 4);
    list.forEach(({ net }, i) => {
      const slot = (a + b) / 2 + (i - (list.length - 1) / 2) * gap;
      const free = (x: number) => busy[row].free(x, net) && busy[row + 1].free(x, net);
      const range: Span = [a + edge, b - edge];
      const before = (net.above.get(row) ?? []).find((x) => x >= range[0] && x <= range[1] && free(x));
      const x = before ?? nearest(slot, range, 1, free);
      net.pass.set(row, x);
      push(net.below, row, x);
      push(net.above, row + 1, x);
      busy[row].add(x, net);
      busy[row + 1].add(x, net);
    });
  }
}

/** The allowed x nearest to the wanted one, or the wanted one when everything is full. */
function nearest(x: number, [lo, hi]: Span, step: number, free: (x: number) => boolean): number {
  for (let d = 0; d <= hi - lo; d += step) {
    if (x - d >= lo && x - d <= hi && free(x - d)) return x - d;
    if (x + d >= lo && x + d <= hi && free(x + d)) return x + d;
  }
  return x;
}

/** The x positions in use in one channel, so that two nets never run on top of each other vertically. */
class Taken {
  private at = new Map<number, { x: number; net: unknown }[]>();
  constructor(private dist: number) {}
  add(x: number, net: unknown): void {
    push(this.at, Math.floor(x / this.dist), { x, net });
  }
  free(x: number, net: unknown): boolean {
    const k = Math.floor(x / this.dist);
    for (let i = k - 1; i <= k + 1; i++) for (const t of this.at.get(i) ?? []) if (t.net !== net && Math.abs(t.x - x) < this.dist) return false;
    return true;
  }
}

// ---------- ports ----------

const portKey = (spot: Spot, fromTop: boolean) => `${spot.id}\n${fromTop}`;

function placePorts(nets: Net[], busy: Taken[], withInner: Set<string>, pitch: number): Map<Net, Map<string, Port>> {
  interface Use { net: Net; spot: Spot; top: boolean; ch: number; want: number }
  const sides = new Map<string, Use[]>();
  for (const net of nets) {
    const known = (ch: number) => [...(net.above.get(ch) ?? []), ...(net.below.get(ch) ?? [])];
    const first = firstChannel(net);
    const near = [...net.ends].filter((e) => channelOf(net, e) === first).map(mid);
    push(sides, portKey(net.hub, !net.down), { net, spot: net.hub, top: !net.down, ch: first, want: mean([...near, ...known(first)]) });
    for (const spot of net.ends) {
      const ch = channelOf(net, spot);
      const top = ch === spot.row;
      const via = known(ch);
      push(sides, portKey(spot, top), { net, spot, top, ch, want: ch === first || !via.length ? mid(net.hub) : mean(via) });
    }
  }

  const out = new Map<Net, Map<string, Port>>(nets.map((n) => [n, new Map()]));
  const meet = (u: Use, x: number) => {
    push(u.top ? u.net.below : u.net.above, u.ch, x);
    busy[u.ch].add(x, u.net);
  };

  // Cards behind other cards of their box: down a gutter of the box, then in from the side.
  const lanes = new Map<string, Use[]>();
  const direct: Use[][] = [];
  for (const uses of sides.values()) {
    const { spot, top } = uses[0];
    uses.sort((a, b) => a.want - b.want);
    if (!spot.inner || (top ? spot.inner.openTop : spot.inner.openBottom)) direct.push(uses);
    // Lines from above come in on the left of a card, lines from below on the right.
    else for (const u of uses) push(lanes, `${spot.inner.box}\n${top ? spot.inner.col : spot.inner.col + 1}`, u);
  }
  const heights = new Map<string, number>();
  for (const uses of lanes.values()) {
    const { inner } = uses[0].spot;
    const mine = [...new Set(uses.map((u) => u.net))];
    uses.forEach((u) => {
      const [a, b] = inner!.gutters[u.top ? u.spot.inner!.col : u.spot.inner!.col + 1];
      // Each half of a gutter serves the cards next to it, with room for the arrowhead.
      const k = u.top ? u.spot.inner!.col : u.spot.inner!.col + 1;
      const m = k === 0 || k === inner!.gutters.length - 1 ? (u.top ? a + 2 : b - 2) : (a + b) / 2;
      const [lo, hi] = u.top ? [m, Math.max(m + 1, b - 9)] : [Math.min(m - 1, a + 9), m];
      const x = lo + ((hi - lo) * (mine.indexOf(u.net) + 1)) / (mine.length + 1);
      const key = portKey(u.spot, u.top);
      const n = sides.get(key)!.length;
      const i = heights.get(key) ?? 0;
      heights.set(key, i + 1);
      const y = u.spot.y + Math.min(u.spot.h, 120) * (0.25 + (0.5 * (i + 1)) / (n + 1));
      out.get(u.net)!.set(key, [{ x: u.top ? u.spot.x : u.spot.x + u.spot.w, y }, { x, y }]);
      meet(u, x);
    });
  }

  // Everything else: side by side along the edge, in the order of where the lines lead.
  // Crowded cards first, single lines can then line up with them and become straight.
  direct.sort((a, b) => b.length - a.length || b[0].net.ends.size - a[0].net.ends.size);
  for (const uses of direct) {
    const { spot, top } = uses[0];
    const lo = spot.x + Math.min(14, spot.w * 0.12);
    // The right part belongs to lines that stay in the box.
    const hi = spot.x + spot.w * (withInner.has(spot.id) ? 0.62 : 1) - Math.min(14, spot.w * 0.12);
    const gap = (hi - lo) / uses.length;
    uses.forEach((u, i) => {
      const range: Span = uses.length === 1 ? [lo, hi] : [lo + gap * i, lo + gap * (i + 1)];
      const slot = (range[0] + range[1]) / 2;
      const straight = [...(u.net.above.get(u.ch) ?? []), ...(u.net.below.get(u.ch) ?? [])]
        .filter((x) => x >= range[0] && x <= range[1] && busy[u.ch].free(x, u.net))
        .sort((a, b) => Math.abs(a - slot) - Math.abs(b - slot))[0];
      const x = straight ?? nearest(slot, range, 1, (v) => busy[u.ch].free(v, u.net));
      out.get(u.net)!.set(portKey(spot, top), [{ x, y: top ? spot.y : spot.y + spot.h }]);
      meet(u, x);
    });
  }
  return out;
}

// ---------- tracks ----------

interface Bus {
  net: Net;
  lo: number;
  hi: number;
  up: number[];
  down: number[];
}
/** Above this many lines in one channel nobody can follow single ones, so do not spend time on their order. */
const SORT_MAX = 90;

function placeTracks(rows: Row[], nets: Net[], pitch: number): number[] {
  const tracks: number[] = [];
  const channels = new Map<number, Bus[]>();
  for (const net of nets) {
    for (const ch of new Set([...net.above.keys(), ...net.below.keys()])) {
      const up = net.above.get(ch) ?? [];
      const down = net.below.get(ch) ?? [];
      const all = [...up, ...down];
      const bus = { net, up, down, lo: Math.min(...all), hi: Math.max(...all) };
      if (bus.hi - bus.lo > 0.5) push(channels, ch, bus);
    }
  }
  for (let ch = 0; ch <= rows.length; ch++) {
    const buses = channels.get(ch) ?? [];
    const order = sortBuses(buses, pitch);
    // A track is reused as soon as the lines on it do not touch.
    const at: number[] = [];
    order.forEach((b, i) => {
      let t = 0;
      for (let j = 0; j < i; j++) if (at[j] >= t && order[j].lo < b.hi + pitch && b.lo < order[j].hi + pitch) t = at[j] + 1;
      at.push(t);
    });
    const n = (tracks[ch] = at.reduce((m, t) => Math.max(m, t + 1), 0));
    const above = rows[ch - 1];
    const lo = (above ? above.y + above.h : (rows[0]?.y ?? 0) - 40) + STUB;
    const hi = rows[ch] ? rows[ch].y - Math.max(STUB + 4, rows[ch].clear ?? 0) : lo + n * pitch;
    const gap = Math.min(pitch, (hi - lo) / Math.max(1, n));
    order.forEach((b, i) => b.net.y.set(ch, (lo + hi) / 2 + (at[i] - (n - 1) / 2) * gap));
  }
  return tracks;
}

/** Crossings when `a` runs above `b`: b's lines from above cut a, a's lines to below cut b. */
function crossings(a: Bus, b: Bus, pitch: number): number {
  let n = 0;
  for (const x of b.up) if (x > a.lo && x < a.hi) n++;
  for (const x of a.down) if (x > b.lo && x < b.hi) n++;
  // Worse than a crossing: running on top of each other.
  for (const x of a.down) for (const y of b.up) if (Math.abs(x - y) < pitch / 2) n += 20;
  return n;
}

function sortBuses(buses: Bus[], pitch: number): Bus[] {
  const order = [...buses].sort((a, b) => a.hi - a.lo - (b.hi - b.lo) || a.lo - b.lo);
  if (order.length > SORT_MAX) return order;
  const cost = order.map((a) => order.map((b) => (a === b ? 0 : crossings(a, b, pitch))));
  const at = order.map((_, i) => i);
  // Take out one line at a time and put it back where it crosses the least.
  for (let round = 0, better = true; better && round < 6; round++) {
    better = false;
    for (let i = 0; i < at.length; i++) {
      const [me] = at.splice(i, 1);
      let now = at.reduce((s, o) => s + cost[me][o], 0);
      let best = now;
      let pos = 0;
      let old = now;
      at.forEach((o, j) => {
        now += cost[o][me] - cost[me][o];
        if (j + 1 === i) old = now;
        if (now < best) [best, pos] = [now, j + 1];
      });
      if (best < old) better = true;
      else pos = i;
      at.splice(pos, 0, me);
    }
  }
  return at.map((i) => order[i]);
}

// ---------- points ----------

function trace(net: Net, end: Spot, ports: Map<Net, Map<string, Port>>): Pt[] {
  const mine = ports.get(net)!;
  const start = mine.get(portKey(net.hub, !net.down))!;
  const goal = channelOf(net, end);
  const stop = mine.get(portKey(end, goal === end.row))!;
  const pts = [...start];
  let x = start[start.length - 1].x;
  for (let ch = firstChannel(net); ; ch += net.down ? 1 : -1) {
    const next = ch === goal ? stop[stop.length - 1].x : net.pass.get(net.down ? ch : ch - 1)!;
    const y = net.y.get(ch);
    if (y !== undefined) pts.push({ x, y }, { x: next, y });
    x = next;
    if (ch === goal) break;
  }
  return [...pts, ...[...stop].reverse()];
}

/** Drop points that change nothing. */
function tidy(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  const same = (a: number, b: number) => Math.abs(a - b) < 0.05;
  for (const p of pts) {
    const a = out[out.length - 2];
    const b = out[out.length - 1];
    if (b && same(b.x, p.x) && same(b.y, p.y)) continue;
    if (a && ((same(a.x, b.x) && same(b.x, p.x)) || (same(a.y, b.y) && same(b.y, p.y)))) out.pop();
    out.push(p);
  }
  return out;
}

// ---------- inside one box ----------

/** Links between cards of one box use the strips between its lines of cards. */
function routeInside(spots: Map<string, Spot>, wires: Wire[], which: number[], paths: Pt[][]): void {
  // One lane per source card in every strip, so that the links of one card stay together.
  const lanes = new Map<string, string[]>();
  const strip = (s: Spot, line: number, hub: string) => {
    const key = `${s.inner!.box}\n${line}`;
    const list = lanes.get(key) ?? [];
    if (!list.includes(hub)) push(lanes, key, hub);
    return () => {
      const all = lanes.get(key)!;
      const { top, pitch, gapBelow } = s.inner!;
      return top + line * pitch - gapBelow + (gapBelow * (all.indexOf(hub) + 1)) / (all.length + 1);
    };
  };
  const later: (() => void)[] = [];
  for (const i of which) {
    const a = spots.get(wires[i].from)!;
    const b = spots.get(wires[i].to)!;
    const [p, q] = [a.inner!, b.inner!];
    const right = b.x > a.x;
    if (p.line === q.line && Math.abs(p.col - q.col) === 1) {
      const y = a.y + Math.min(a.h, b.h) * (right ? 0.42 : 0.66);
      paths[i] = [{ x: right ? a.x + a.w : a.x, y }, { x: right ? b.x : b.x + b.w, y }];
      continue;
    }
    const [u, l] = p.line <= q.line ? [a, b] : [b, a];
    const flat = p.line === q.line;
    const y1 = strip(u, u.inner!.line + 1, a.id);
    const far = l.inner!.line > u.inner!.line + 1;
    const y2 = far ? strip(l, l.inner!.line, a.id) : y1;
    later.push(() => {
      // Out at one place and in at another, so that arrows and plain ends do not mix.
      const x1 = u.x + u.w * (u === a ? 0.76 : 0.88);
      const x2 = l.x + l.w * (l === a ? 0.76 : 0.88);
      const pts: Pt[] = [{ x: x1, y: u.y + u.h }, { x: x1, y: y1() }];
      if (far) {
        const [g1, g2] = l.inner!.gutters[l.x >= u.x ? l.inner!.col : l.inner!.col + 1];
        pts.push({ x: (g1 + g2) / 2, y: y1() }, { x: (g1 + g2) / 2, y: y2() });
      }
      pts.push({ x: x2, y: y2() }, { x: x2, y: flat ? l.y + l.h : l.y });
      paths[i] = tidy(u === a ? pts : pts.reverse());
    });
  }
  later.forEach((f) => f());
}

// ---------- drawing ----------

const r1 = (n: number) => Math.round(n * 10) / 10;

/** SVG path with rounded corners. */
export function toPath(pts: Pt[], radius: number): string {
  let d = `M${r1(pts[0].x)} ${r1(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    // Every piece is horizontal or vertical, so this is its length.
    const l1 = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    const l2 = Math.abs(c.x - b.x) + Math.abs(c.y - b.y);
    const r = Math.min(radius, l1 / 2, l2 / 2);
    const p = { x: b.x + ((a.x - b.x) * r) / l1, y: b.y + ((a.y - b.y) * r) / l1 };
    const q = { x: b.x + ((c.x - b.x) * r) / l2, y: b.y + ((c.y - b.y) * r) / l2 };
    d += `L${r1(p.x)} ${r1(p.y)}Q${r1(b.x)} ${r1(b.y)} ${r1(q.x)} ${r1(q.y)}`;
  }
  const z = pts[pts.length - 1];
  return `${d}L${r1(z.x)} ${r1(z.y)}`;
}
