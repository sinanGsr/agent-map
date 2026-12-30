// Compares two texts line by line. Pure and without imports: the extension counts lines with it, and the
// review in the webview draws it.
//
// Three steps, cheapest first: skip what is equal at both ends; hold on to lines that occur exactly once in both
// texts ("patience diff": such lines are real landmarks, a lone "}" is not); compare the small pieces between them
// with Myers' algorithm. Myers works in bounded rounds, so a rewritten file costs little: its result may then be
// longer than the shortest one, but it is always correct.

export interface DiffRow {
  sign: ' ' | '+' | '-';
  text: string;
  /** 1-based line number in the text before and after; missing where the line does not exist. */
  old?: number;
  now?: number;
}

/** Every line of both texts, in reading order; removed lines come before the added ones that replace them. */
export function diffRows(before: string, after: string): DiffRow[] {
  const a = linesOf(before);
  const b = linesOf(after);
  const partner = match(a, b);
  const rows: DiffRow[] = [];
  let j = 0;
  for (let i = 0; i <= a.length; i++) {
    // Removed lines go out as they come; added ones wait until the next line that both texts have.
    if (i < a.length && partner[i] < 0) {
      rows.push({ sign: '-', text: a[i], old: i + 1 });
      continue;
    }
    for (const end = i < a.length ? partner[i] : b.length; j < end; j++) rows.push({ sign: '+', text: b[j], now: j + 1 });
    if (i < a.length) rows.push({ sign: ' ', text: b[j], old: i + 1, now: ++j });
  }
  return rows;
}

export function countChanges(before: string, after: string): { added: number; removed: number } {
  const rows = diffRows(before, after);
  return { added: rows.filter((r) => r.sign === '+').length, removed: rows.filter((r) => r.sign === '-').length };
}

/** Windows line ends are no difference, and the newline that ends the last line starts no new one. */
export function linesOf(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  if (!lines[lines.length - 1]) lines.pop();
  return lines;
}

/** For each line of `a` the line of `b` it stays, or -1 when it was removed. Always rising. */
function match(a: string[], b: string[]): Int32Array {
  // Numbers instead of texts: from here on two lines compare in one step.
  const ids = new Map<string, number>();
  const idOf = (line: string) => {
    let id = ids.get(line);
    if (id === undefined) ids.set(line, (id = ids.size));
    return id;
  };
  const x = Int32Array.from(a, idOf);
  const y = Int32Array.from(b, idOf);
  const partner = new Int32Array(x.length).fill(-1);
  const count = { x: new Int32Array(ids.size), y: new Int32Array(ids.size), at: new Int32Array(ids.size) };

  const compare = (x0: number, x1: number, y0: number, y1: number, depth: number): void => {
    while (x0 < x1 && y0 < y1 && x[x0] === y[y0]) partner[x0++] = y0++;
    while (x0 < x1 && y0 < y1 && x[x1 - 1] === y[y1 - 1]) partner[--x1] = --y1;
    if (x0 === x1 || y0 === y1) return;
    // Each level may find new landmarks, because a line can be the only one of its kind within a piece.
    const marks = depth < 12 ? landmarks(x, y, x0, x1, y0, y1, count) : [];
    if (!marks.length) return myers(x, y, x0, x1, y0, y1, partner);
    for (const [i, j] of [...marks, [x1, y1]]) {
      compare(x0, i, y0, j, depth + 1);
      if (i < x1) partner[i] = j;
      x0 = i + 1;
      y0 = j + 1;
    }
  };
  compare(0, x.length, 0, y.length, 0);
  return partner;
}

/** Lines that occur once in both pieces, without the ones that moved: the longest row of them in the same order. */
function landmarks(x: Int32Array, y: Int32Array, x0: number, x1: number, y0: number, y1: number, count: { x: Int32Array; y: Int32Array; at: Int32Array }): [number, number][] {
  for (let i = x0; i < x1; i++) count.x[x[i]]++;
  for (let j = y0; j < y1; j++) {
    count.y[y[j]]++;
    count.at[y[j]] = j;
  }
  const pairs: [number, number][] = [];
  for (let i = x0; i < x1; i++) if (count.x[x[i]] === 1 && count.y[x[i]] === 1) pairs.push([i, count.at[x[i]]]);
  for (let i = x0; i < x1; i++) count.x[x[i]] = 0;
  for (let j = y0; j < y1; j++) count.y[y[j]] = 0;

  // Longest rising sequence: tails[k] is the pair that ends the best sequence of length k + 1.
  const tails: number[] = [];
  const previous = new Int32Array(pairs.length);
  pairs.forEach(([, j], p) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (pairs[tails[mid]][1] < j) low = mid + 1;
      else high = mid;
    }
    previous[p] = low ? tails[low - 1] : -1;
    tails[low] = p;
  });
  const best: [number, number][] = [];
  for (let p = tails.length ? tails[tails.length - 1] : -1; p >= 0; p = previous[p]) best.push(pairs[p]);
  return best.reverse();
}

/** Steps (added or removed lines) per round. Time and memory of a round grow with its square. */
const ROUND = 128;

/** Myers' greedy comparison. After ROUND steps it keeps the path that got furthest and goes on from its end. */
function myers(x: Int32Array, y: Int32Array, x0: number, x1: number, y0: number, y1: number, partner: Int32Array): void {
  while (x0 < x1 && y0 < y1) {
    const n = x1 - x0;
    const m = y1 - y0;
    const zero = ROUND + 1;
    // reach[k]: how many lines of x are done on diagonal k = (lines of x) - (lines of y).
    const reach = new Int32Array(2 * ROUND + 3);
    const trace: Int32Array[] = [];
    let end = { d: 0, k: 0, sum: -1 };
    search: for (let d = 0; d <= ROUND; d++) {
      trace.push(reach.slice(zero - d - 1, zero + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let i = d && (k === -d || (k !== d && reach[zero + k - 1] < reach[zero + k + 1])) ? reach[zero + k + 1] : d ? reach[zero + k - 1] + 1 : 0;
        // Ran over an edge: keep the number so that the neighbours can go on, but it is no place to stop.
        let j = i - k;
        while (i < n && j < m && x[x0 + i] === y[y0 + j]) i++, j++;
        reach[zero + k] = i;
        if (i > n || j > m) continue;
        if (i + j > end.sum) end = { d, k, sum: i + j };
        if (i === n && j === m) break search;
      }
    }
    // Walk back from the end, noting the equal lines.
    let i = (end.sum + end.k) / 2;
    const reached = { i, j: i - end.k };
    for (let { d, k } = end; d >= 0; d--) {
      const old = trace[d]; // reach before step d; index 0 is diagonal -d - 1
      const at = (diagonal: number) => old[diagonal + d + 1];
      const down = d > 0 && (k === -d || (k !== d && at(k - 1) < at(k + 1)));
      const start = d ? (down ? at(k + 1) : at(k - 1) + 1) : 0;
      while (i > start) {
        i--;
        partner[x0 + i] = y0 + i - k;
      }
      if (!d) break;
      k += down ? 1 : -1;
      i = at(k);
    }
    x0 += reached.i;
    y0 += reached.j;
  }
}
