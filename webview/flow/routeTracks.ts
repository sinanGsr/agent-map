// Which line runs on which track of a channel (route.ts explains the picture). Pure, and the part of the
// routing that grows fastest: a channel of a big map holds thousands of lines, so nothing here may
// compare every line with every other one, except the small sort for channels one can still follow.

/** One bundle of lines in one channel: a horizontal piece and the verticals that meet it. */
export interface Bus {
  lo: number;
  hi: number;
  /** x of the verticals from above and from below, sorted. */
  up: number[];
  down: number[];
}
/** The lines of one channel in drawing order, the track of each, and how many tracks that takes. */
export interface Channel<B extends Bus> {
  order: B[];
  at: number[];
  tracks: number;
}
/** Above this many lines in one channel nobody can follow single ones, so do not spend time on their order. */
const SORT_MAX = 90;

export function assignTracks<B extends Bus>(buses: B[], pitch: number): Channel<B> {
  const order = sortBuses(buses, pitch);
  const at = stackUp(order, pitch);
  let tracks = 0;
  for (const t of at) tracks = Math.max(tracks, t + 1);
  return { order, at, tracks };
}

/** Index of the first entry that is not below `x`. */
export function lowerBound(sorted: ArrayLike<number>, x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (sorted[m] < x) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/**
 * One track below the lowest earlier line it touches; so a track is reused where nothing is in the way.
 * Two lines touch when one of them starts inside the other. That gives two questions with quick answers:
 * the lowest line starting inside me (`starts`), and the lowest line covering my start (`covers`).
 */
function stackUp(order: Bus[], pitch: number): number[] {
  const los = Float64Array.from(order, (b) => b.lo).sort();
  const size = los.length;
  // Two flat segment trees: leaves at size..2*size, the parent of i at i >> 1. Values are track + 1.
  const starts = new Int32Array(2 * size);
  const covers = new Int32Array(2 * size);
  return order.map((b) => {
    const from = lowerBound(los, b.lo) + size;
    const to = lowerBound(los, b.hi + pitch) + size;
    let t = 0;
    for (let l = from, r = to; l < r; l >>= 1, r >>= 1) {
      if (l & 1) t = Math.max(t, starts[l++]);
      if (r & 1) t = Math.max(t, starts[--r]);
    }
    for (let i = from; i; i >>= 1) t = Math.max(t, covers[i]);
    for (let i = from; i; i >>= 1) starts[i] = Math.max(starts[i], t + 1);
    for (let l = from, r = to; l < r; l >>= 1, r >>= 1) {
      if (l & 1) covers[l] = Math.max(covers[l++], t + 1);
      if (r & 1) covers[--r] = Math.max(covers[r], t + 1);
    }
    return t;
  });
}

/** How many of the sorted xs lie between lo and hi, both excluded. */
function countInside(xs: number[], lo: number, hi: number): number {
  let i = lowerBound(xs, lo);
  while (i < xs.length && xs[i] === lo) i++;
  return Math.max(0, lowerBound(xs, hi) - i);
}

/** Crossings when `a` runs above `b`: b's lines from above cut a, a's lines to below cut b. */
function crossings(a: Bus, b: Bus, pitch: number): number {
  let n = countInside(b.up, a.lo, a.hi) + countInside(a.down, b.lo, b.hi);
  // Worse than a crossing: running on top of each other. Both lists are sorted, so walk along them once.
  const near = pitch / 2;
  let first = 0;
  for (const x of a.down) {
    while (first < b.up.length && x - b.up[first] >= near) first++;
    for (let i = first; i < b.up.length && b.up[i] - x < near; i++) n += 20;
  }
  return n;
}

function sortBuses<B extends Bus>(buses: B[], pitch: number): B[] {
  const order = [...buses].sort((a, b) => a.hi - a.lo - (b.hi - b.lo) || a.lo - b.lo);
  if (order.length > SORT_MAX) return order;
  const cost = order.map((a) => order.map((b) => (a === b ? 0 : crossings(a, b, pitch))));
  const at = order.map((_, i) => i);
  // Take out one line at a time and put it back where it crosses the least.
  for (let round = 0, better = true; better && round < 6; round++) {
    better = false;
    for (let i = 0; i < at.length; i++) {
      const [me] = at.splice(i, 1);
      const mine = cost[me];
      let now = 0;
      for (const o of at) now += mine[o];
      let best = now;
      let pos = 0;
      let old = now;
      for (let j = 0; j < at.length; j++) {
        now += cost[at[j]][me] - mine[at[j]];
        if (j + 1 === i) old = now;
        if (now < best) [best, pos] = [now, j + 1];
      }
      if (best < old) better = true;
      else pos = i;
      at.splice(pos, 0, me);
    }
  }
  return at.map((i) => order[i]);
}
