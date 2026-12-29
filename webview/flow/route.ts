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

import { assignTracks, lowerBound, type Bus, type Channel } from './routeTracks';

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

/** One bundle: the hub, where it leads, and its x positions. Lists by channel or row are sparse arrays. */
interface Net {
  hub: Spot;
  down: boolean;
  ends: Spot[];
  /** Channels the net runs through: the one at the hub, and the one farthest from it. */
  first: number;
  last: number;
  /** Per channel: the x of every vertical that meets the track, from above and from below. */
  above: number[][];
  below: number[][];
  /** Per row passed: the exact x. */
  pass: number[];
  /** Per channel: height of its track. */
  y: number[];
  ports: Map<Spot, Port>;
}
/** Where a net reaches a spot, `dy` below its top. Coming from a gutter it turns in at `turn`. */
interface Port {
  x: number;
  dy: number;
  turn?: number;
}
interface NetBus extends Bus {
  net: Net;
}

const mid = (s: { x: number; w: number }) => s.x + s.w / 2;
const pushAt = <T>(lists: T[][], i: number, v: T) => {
  const list = lists[i];
  if (list) list.push(v);
  else lists[i] = [v];
};
const mean = (...lists: (number[] | undefined)[]) => {
  let sum = 0;
  let n = 0;
  for (const list of lists) if (list) for (const x of list) [sum, n] = [sum + x, n + 1];
  return sum / n;
};

export function route(rows: Row[], spots: Map<string, Spot>, wires: Wire[], opts: RouteOptions): Routed {
  const plan = planRoute(rows, spots, wires, opts.pitch);
  if (opts.dry) return { paths: [], tracks: plan.tracks };
  const path = plan.at(rows, spots);
  return { paths: wires.map((_, i) => path(i)), tracks: plan.tracks };
}

/** All decisions that need no heights. That is nearly all the work, so the layout keeps it for drawing. */
export interface Plan {
  /** Tracks needed per channel. */
  tracks: number[];
  /** With the final heights (same spots, same x): gives the path of a wire, worked out when asked for. */
  at(rows: Row[], spots: Map<string, Spot>): (wire: number) => Pt[];
}

export function planRoute(rows: Row[], planned: Map<string, Spot>, wires: Wire[], pitch: number): Plan {
  // A copy, because its heights change later.
  const spots = new Map<string, Spot>();
  const spot = (id: string) => {
    let s = spots.get(id);
    if (!s) spots.set(id, (s = { ...planned.get(id)! }));
    return s;
  };
  const inside: number[] = [];
  const outside: number[] = [];
  const withInner = new Set<Spot>();
  wires.forEach((w, i) => {
    const a = spot(w.from);
    const b = spot(w.to);
    if (a.inner && a.inner.box === b.inner?.box) {
      inside.push(i);
      withInner.add(a).add(b);
    } else outside.push(i);
  });
  const { nets, netOf } = makeNets(spots, wires, outside);
  const busy = rows.concat(rows.slice(0, 1)).map(() => new Taken(pitch * 0.8));
  passRows(rows, nets, busy, pitch);
  placePorts(nets, busy, withInner);
  const channels = fillChannels(rows, nets, pitch);
  return {
    tracks: channels.map((c) => c.tracks),
    at(rows, placed) {
      for (const [id, s] of spots) ({ y: s.y, inner: s.inner } = placed.get(id)!);
      placeTracks(rows, channels, pitch);
      const within = routeInside(spots, wires, inside);
      return (i) => {
        const net = netOf[i];
        if (!net) return within.get(i)!();
        const from = spots.get(wires[i].from)!;
        return net.hub === from ? tidy(trace(net, spots.get(wires[i].to)!)) : tidy(trace(net, from).reverse());
      };
    },
  };
}

// ---------- nets ----------

function makeNets(spots: Map<string, Spot>, wires: Wire[], which: number[]): { nets: Net[]; netOf: Net[] } {
  // Per kind, so that a spot alone is the key: joined strings are slow with many thousands of wires.
  const degrees = new Map<string, Map<Spot, number>>();
  const hubs = new Map<string, Map<Spot, Net>[]>();
  const wired = which.map((i) => ({ i, kind: wires[i].kind, from: spots.get(wires[i].from)!, to: spots.get(wires[i].to)! }));
  for (const { kind, from, to } of wired) {
    let degree = degrees.get(kind);
    if (!degree) degrees.set(kind, (degree = new Map()));
    degree.set(from, (degree.get(from) ?? 0) + 1);
    degree.set(to, (degree.get(to) ?? 0) + 1);
  }
  const nets: Net[] = [];
  const netOf: Net[] = [];
  const seen = new Map<Net, Set<Spot>>();
  for (const { i, kind, from, to } of wired) {
    // The end with more lines is the hub: that is where a shared trunk saves the most.
    const degree = degrees.get(kind)!;
    const [hub, end] = degree.get(to)! >= degree.get(from)! ? [to, from] : [from, to];
    const down = end.row >= hub.row; // same row: a U through the channel below
    let sides = hubs.get(kind);
    if (!sides) hubs.set(kind, (sides = [new Map(), new Map()]));
    let net = sides[Number(down)].get(hub);
    if (!net) {
      const first = down ? hub.row + 1 : hub.row;
      net = { hub, down, ends: [], first, last: first, above: [], below: [], pass: [], y: [], ports: new Map() };
      sides[Number(down)].set(hub, net);
      nets.push(net);
      seen.set(net, new Set());
    }
    netOf[i] = net;
    if (seen.get(net)!.has(end)) continue;
    seen.get(net)!.add(end);
    net.ends.push(end);
    const ch = channelOf(net, end);
    net.last = down ? Math.max(net.last, ch) : Math.min(net.last, ch);
  }
  return { nets, netOf };
}

/** The channel an end is reached from: from above going down, from below going up or staying in the row. */
const channelOf = (n: Net, end: Spot) => (n.down && end.row > n.hub.row ? end.row : end.row + 1);

// ---------- through the rows ----------

/** A gutter with the nets that want to go through it. */
interface Gutter {
  span: Span;
  /** How many lines fit side by side. */
  room: number;
  users: { net: Net; want: number }[];
}

/** Every net takes one gutter per row it has to pass: near where it is going, but not a crowded one. */
function passRows(rows: Row[], nets: Net[], busy: Taken[], pitch: number): void {
  const gutters = rows.map((r) => r.gutters.map((span): Gutter => ({ span, room: Math.max(1, Math.floor((span[1] - span[0]) / pitch) - 1), users: [] })));
  const mids = rows.map((r) => r.gutters.map(([a, b]) => (a + b) / 2));
  for (const net of nets) {
    const step = net.down ? 1 : -1;
    let x = mid(net.hub);
    for (let ch = net.first; ch !== net.last; ch += step) {
      const row = net.down ? ch : ch - 1;
      // What the net reaches from this channel, and what it reaches from later ones.
      let [lo, hi] = [x, x];
      let [lo2, hi2] = [Infinity, -Infinity];
      let sum = 0;
      let later = 0;
      for (const e of net.ends) {
        const c = channelOf(net, e);
        const m = mid(e);
        if (c === ch) {
          if (m < lo) lo = m;
          if (m > hi) hi = m;
        } else if (net.down ? c > ch : c < ch) {
          if (m < lo2) lo2 = m;
          if (m > hi2) hi2 = m;
          sum += m;
          later++;
        }
      }
      const g = cheapest(gutters[row], mids[row], x, lo, hi, lo2, hi2);
      gutters[row][g].users.push({ net, want: sum / later });
      x = mids[row][g];
    }
  }
  // Row by row from the top, so that a line that goes on in the next row can go on straight.
  gutters.forEach((list, row) => {
    for (const { span: [a, b], users } of list) {
      users.sort((m, n) => m.want - n.want);
      const gap = Math.min(pitch, (b - a) / (users.length + 1));
      const edge = Math.min(pitch, (b - a) / 4);
      users.forEach(({ net }, i) => {
        const slot = (a + b) / 2 + (i - (users.length - 1) / 2) * gap;
        const free = (x: number) => busy[row].free(x, net) && busy[row + 1].free(x, net);
        const range: Span = [a + edge, b - edge];
        const before = net.above[row]?.find((x) => x >= range[0] && x <= range[1] && free(x));
        const x = before ?? nearest(slot, range, 1, free);
        net.pass[row] = x;
        pushAt(net.below, row, x);
        pushAt(net.above, row + 1, x);
        busy[row].add(x, net, false);
        busy[row + 1].add(x, net, true);
      });
    }
  });
}

/** How far v lies outside of a..b. */
const off = (v: number, a: number, b: number) => (v < a ? a - v : v > b ? v - b : 0);

/**
 * The gutter with the least detour from x to lo..hi (this channel) and lo2..hi2 (what comes later).
 * The detour only grows to both sides of its best point, so start there and stop when the detour
 * alone costs more than the best gutter so far: a wide map has hundreds of gutters per row.
 */
function cheapest(gutters: Gutter[], mids: number[], x: number, lo: number, hi: number, lo2: number, hi2: number): number {
  let best = 0;
  let cost = Infinity;
  /** False when nothing beyond this gutter can be better. */
  const look = (g: number): boolean => {
    const v = mids[g];
    // Inside the span of a line that is there anyway, a gutter costs nothing extra.
    const detour = off(v, lo, hi) + off(v, lo2, hi2) + Math.abs(v - x) * 0.05;
    if (detour > cost + 1e-6) return false;
    const { room, users: { length: load } } = gutters[g];
    const c = detour + load * 8 + (load >= room ? 150 * (load - room + 1) : 0);
    if (c < cost || (c === cost && g < best)) [best, cost] = [g, c];
    return true;
  };
  const start = lowerBound(mids, x < lo2 ? Math.min(hi, lo2) : x > hi2 ? Math.max(lo, hi2) : x);
  for (let g = start; g < mids.length && look(g); g++);
  for (let g = start - 1; g >= 0 && look(g); g--);
  return best;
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
  private at: { x: number; net: Net; above: boolean; nr: number }[][] = [];
  private count = 0;
  constructor(private dist: number) {}
  add(x: number, net: Net, above: boolean): void {
    pushAt(this.at, Math.floor(x / this.dist), { x, net, above, nr: this.count++ });
  }
  free(x: number, net: Net): boolean {
    const k = Math.floor(x / this.dist);
    // The middle first: whatever is in there is too close, so in a crowded channel this ends at once.
    return !this.near(k, x, net) && !this.near(k - 1, x, net) && !this.near(k + 1, x, net);
  }
  private near(k: number, x: number, net: Net): boolean {
    const list = this.at[k];
    if (list) for (const t of list) if (t.net !== net && Math.abs(t.x - x) < this.dist) return true;
    return false;
  }
  /** Where the net itself has a vertical in the range already: the free one nearest to `slot`. */
  own(net: Net, [lo, hi]: Span, slot: number): number | undefined {
    let best: { x: number; above: boolean; nr: number } | undefined;
    for (let i = Math.floor(lo / this.dist); i <= Math.floor(hi / this.dist); i++) {
      for (const t of this.at[i] ?? []) {
        if (t.net !== net || t.x < lo || t.x > hi) continue;
        // Equally near: lines from above first, then the older one.
        const d = best ? Math.abs(t.x - slot) - Math.abs(best.x - slot) || Number(best.above) - Number(t.above) || t.nr - best.nr : -1;
        if (d < 0 && this.free(t.x, net)) best = t;
      }
    }
    return best?.x;
  }
}

// ---------- ports ----------

/** The top or the bottom of a spot, with every net that ends there. */
interface Side {
  spot: Spot;
  top: boolean;
  ch: number;
  uses: { net: Net; want: number }[];
  /** Lines placed so far. */
  placed: number;
}

function placePorts(nets: Net[], busy: Taken[], withInner: Set<Spot>): void {
  const sides: Side[] = [];
  const known = [new Map<Spot, Side>(), new Map<Spot, Side>()];
  const use = (spot: Spot, top: boolean, ch: number, net: Net, want: number) => {
    let side = known[Number(top)].get(spot);
    if (!side) {
      side = { spot, top, ch, uses: [], placed: 0 };
      known[Number(top)].set(spot, side);
      sides.push(side);
    }
    side.uses.push({ net, want });
  };
  for (const net of nets) {
    const { first, hub } = net;
    const near = net.ends.filter((e) => channelOf(net, e) === first).map(mid);
    use(hub, !net.down, first, net, mean(near, net.above[first], net.below[first]));
    for (const spot of net.ends) {
      const ch = channelOf(net, spot);
      const via = ch !== first && (net.above[ch] || net.below[ch]);
      use(spot, ch === spot.row, ch, net, via ? mean(net.above[ch], net.below[ch]) : mid(hub));
    }
  }

  const meet = ({ top, ch }: Side, net: Net, x: number) => {
    pushAt(top ? net.below : net.above, ch, x);
    busy[ch].add(x, net, !top);
  };

  // Cards behind other cards of their box: down a gutter of the box, then in from the side.
  const lanes = new Map<string, { side: Side; net: Net }[]>();
  const direct: Side[] = [];
  for (const side of sides) {
    const { spot: { inner }, top, uses } = side;
    uses.sort((a, b) => a.want - b.want);
    if (!inner || (top ? inner.openTop : inner.openBottom)) {
      direct.push(side);
      continue;
    }
    // Lines from above come in on the left of a card, lines from below on the right.
    const key = `${inner.box}\n${top ? inner.col : inner.col + 1}`;
    let lane = lanes.get(key);
    if (!lane) lanes.set(key, (lane = []));
    for (const { net } of uses) lane.push({ side, net });
  }
  for (const uses of lanes.values()) {
    const place = new Map<Net, number>();
    for (const { net } of uses) if (!place.has(net)) place.set(net, place.size + 1);
    const { gutters } = uses[0].side.spot.inner!;
    for (const { side, net } of uses) {
      const { spot, top } = side;
      // Each half of a gutter serves the cards next to it, with room for the arrowhead.
      const k = top ? spot.inner!.col : spot.inner!.col + 1;
      const [a, b] = gutters[k];
      const m = k === 0 || k === gutters.length - 1 ? (top ? a + 2 : b - 2) : (a + b) / 2;
      const [lo, hi] = top ? [m, Math.max(m + 1, b - 9)] : [Math.min(m - 1, a + 9), m];
      const turn = lo + ((hi - lo) * place.get(net)!) / (place.size + 1);
      const dy = Math.min(spot.h, 120) * (0.25 + (0.5 * ++side.placed) / (side.uses.length + 1));
      net.ports.set(spot, { x: top ? spot.x : spot.x + spot.w, dy, turn });
      meet(side, net, turn);
    }
  }

  // Everything else: side by side along the edge, in the order of where the lines lead.
  // Crowded cards first, single lines can then line up with them and become straight.
  direct.sort((a, b) => b.uses.length - a.uses.length || b.uses[0].net.ends.length - a.uses[0].net.ends.length);
  for (const side of direct) {
    const { spot, top, ch, uses } = side;
    const lo = spot.x + Math.min(14, spot.w * 0.12);
    // The right part belongs to lines that stay in the box.
    const hi = spot.x + spot.w * (withInner.has(spot) ? 0.62 : 1) - Math.min(14, spot.w * 0.12);
    const gap = (hi - lo) / uses.length;
    uses.forEach(({ net }, i) => {
      const range: Span = uses.length === 1 ? [lo, hi] : [lo + gap * i, lo + gap * (i + 1)];
      const slot = (range[0] + range[1]) / 2;
      const x = busy[ch].own(net, range, slot) ?? nearest(slot, range, 1, (v) => busy[ch].free(v, net));
      net.ports.set(spot, { x, dy: top ? 0 : spot.h });
      meet(side, net, x);
    });
  }
}

// ---------- tracks ----------

/** What runs in each channel, and on which track. */
function fillChannels(rows: Row[], nets: Net[], pitch: number): Channel<NetBus>[] {
  const buses: NetBus[][] = [...Array(rows.length + 1)].map(() => []);
  const up = (a: number, b: number) => a - b;
  for (const net of nets) {
    for (let ch = Math.min(net.first, net.last); ch <= Math.max(net.first, net.last); ch++) {
      const above = [...(net.above[ch] ?? [])].sort(up);
      const below = [...(net.below[ch] ?? [])].sort(up);
      const lo = Math.min(above[0] ?? Infinity, below[0] ?? Infinity);
      const hi = Math.max(above[above.length - 1] ?? -Infinity, below[below.length - 1] ?? -Infinity);
      if (hi - lo > 0.5) buses[ch].push({ net, up: above, down: below, lo, hi });
    }
  }
  return buses.map((list) => assignTracks(list, pitch));
}

/** Heights of the tracks, once the channels have theirs. */
function placeTracks(rows: Row[], channels: Channel<NetBus>[], pitch: number): void {
  channels.forEach(({ order, at, tracks: n }, ch) => {
    const above = rows[ch - 1];
    const lo = (above ? above.y + above.h : (rows[0]?.y ?? 0) - 40) + STUB;
    const hi = rows[ch] ? rows[ch].y - Math.max(STUB + 4, rows[ch].clear ?? 0) : lo + n * pitch;
    const gap = Math.min(pitch, (hi - lo) / Math.max(1, n));
    order.forEach((b, i) => (b.net.y[ch] = (lo + hi) / 2 + (at[i] - (n - 1) / 2) * gap));
  });
}

// ---------- points ----------

/** From the hub to one of the ends. */
function trace(net: Net, end: Spot): Pt[] {
  const { hub, ports } = net;
  const start = ports.get(hub)!;
  const stop = ports.get(end)!;
  const goal = channelOf(net, end);
  const pts: Pt[] = [{ x: start.x, y: hub.y + start.dy }];
  let x = start.turn ?? start.x;
  if (start.turn !== undefined) pts.push({ x, y: hub.y + start.dy });
  for (let ch = net.first; ; ch += net.down ? 1 : -1) {
    const next = ch === goal ? (stop.turn ?? stop.x) : net.pass[net.down ? ch : ch - 1];
    const y = net.y[ch];
    if (y !== undefined) pts.push({ x, y }, { x: next, y });
    x = next;
    if (ch === goal) break;
  }
  if (stop.turn !== undefined) pts.push({ x, y: end.y + stop.dy });
  pts.push({ x: stop.x, y: end.y + stop.dy });
  return pts;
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
function routeInside(spots: Map<string, Spot>, wires: Wire[], which: number[]): Map<number, () => Pt[]> {
  const out = new Map<number, () => Pt[]>();
  // One lane per source card in every strip, so that the links of one card stay together.
  const lanes = new Map<string, Map<Spot, number>>();
  const strip = (s: Spot, line: number, hub: Spot) => {
    const key = `${s.inner!.box}\n${line}`;
    let all = lanes.get(key);
    if (!all) lanes.set(key, (all = new Map()));
    if (!all.has(hub)) all.set(hub, all.size + 1);
    // Asked for later, when all lanes of the strip are known.
    return () => {
      const { top, pitch, gapBelow } = s.inner!;
      return top + line * pitch - gapBelow + (gapBelow * all.get(hub)!) / (all.size + 1);
    };
  };
  for (const i of which) {
    const a = spots.get(wires[i].from)!;
    const b = spots.get(wires[i].to)!;
    const [p, q] = [a.inner!, b.inner!];
    const right = b.x > a.x;
    if (p.line === q.line && Math.abs(p.col - q.col) === 1) {
      const y = a.y + Math.min(a.h, b.h) * (right ? 0.42 : 0.66);
      out.set(i, () => [{ x: right ? a.x + a.w : a.x, y }, { x: right ? b.x : b.x + b.w, y }]);
      continue;
    }
    const [u, l] = p.line <= q.line ? [a, b] : [b, a];
    const flat = p.line === q.line;
    const y1 = strip(u, u.inner!.line + 1, a);
    const far = l.inner!.line > u.inner!.line + 1;
    const y2 = far ? strip(l, l.inner!.line, a) : y1;
    out.set(i, () => {
      // Out at one place and in at another, so that arrows and plain ends do not mix.
      const x1 = u.x + u.w * (u === a ? 0.76 : 0.88);
      const x2 = l.x + l.w * (l === a ? 0.76 : 0.88);
      const pts: Pt[] = [{ x: x1, y: u.y + u.h }, { x: x1, y: y1() }];
      if (far) {
        const [g1, g2] = l.inner!.gutters[l.x >= u.x ? l.inner!.col : l.inner!.col + 1];
        pts.push({ x: (g1 + g2) / 2, y: y1() }, { x: (g1 + g2) / 2, y: y2() });
      }
      pts.push({ x: x2, y: y2() }, { x: x2, y: flat ? l.y + l.h : l.y });
      return tidy(u === a ? pts : pts.reverse());
    });
  }
  return out;
}

// ---------- drawing ----------

/** One decimal. From whole numbers, because writing fractions as text is most of the work for a path. */
const r1 = (n: number): string => {
  const t = Math.round(n * 10);
  const last = t % 10;
  return t < 0 || !last ? `${t / 10}` : `${(t - last) / 10}.${last}`;
};

/** SVG path with rounded corners. */
export function toPath(pts: Pt[], radius: number): string {
  let d = `M${r1(pts[0].x)} ${r1(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const c = pts[i + 1];
    // Every piece is horizontal or vertical, so this is its length.
    const l1 = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    const l2 = Math.abs(c.x - b.x) + Math.abs(c.y - b.y);
    const r = Math.min(radius, l1 / 2, l2 / 2);
    d += `L${r1(b.x + ((a.x - b.x) * r) / l1)} ${r1(b.y + ((a.y - b.y) * r) / l1)}`;
    d += `Q${r1(b.x)} ${r1(b.y)} ${r1(b.x + ((c.x - b.x) * r) / l2)} ${r1(b.y + ((c.y - b.y) * r) / l2)}`;
  }
  const z = pts[pts.length - 1];
  return `${d}L${r1(z.x)} ${r1(z.y)}`;
}
