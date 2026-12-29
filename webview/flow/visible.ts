// What is on the screen? Pure, unit-tested. On a big map only that is drawn (bigMap.ts), so every question
// here is asked again and again while the camera moves, and none may look at the whole project.
import type { Curve, Rect } from './layout';

/** Up to this many cards everything is simply in the page. More would freeze a slow computer. */
export const BIG_ABOVE = 300;
/** A line is much cheaper than a card, but thousands of them are not. */
const BIG_LINES = 1000;
export const isBig = (cards: number, lines: number) => cards > BIG_ABOVE || lines > BIG_LINES;

/** Below this zoom the text of a card cannot be read, so a colored block says as much. */
const READABLE = 0.55;
/** Around the limit nothing changes, or a small wobble of the fingers would redraw everything each time. */
export const readable = (zoom: number, was: boolean) => zoom >= (was ? READABLE * 0.92 : READABLE);

export const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
export const covers = (outer: Rect, inner: Rect) =>
  outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h;
/** Larger on every side by a part of its own size. */
export const grow = (r: Rect, by: number): Rect => ({ x: r.x - r.w * by, y: r.y - r.h * by, w: r.w * (1 + 2 * by), h: r.h * (1 + 2 * by) });

/** The part of the map a camera shows. */
export const seenBy = (cam: { x: number; y: number; z: number }, size: { w: number; h: number }): Rect =>
  ({ x: -cam.x / cam.z, y: -cam.y / cam.z, w: size.w / cam.z, h: size.h / cam.z });

/** Finds rectangles by place. The map is cut into squares, and each square knows who is in it. */
export class Grid<T extends Rect> {
  private squares = new Map<string, number[]>();
  constructor(private items: T[], private side = 900) {
    items.forEach((r, i) => this.each(r, (key) => {
      const list = this.squares.get(key);
      if (list) list.push(i);
      else this.squares.set(key, [i]);
    }));
  }

  private each(r: Rect, visit: (key: string) => void): void {
    const s = this.side;
    for (let cx = Math.floor(r.x / s); cx <= Math.floor((r.x + r.w) / s); cx++) {
      for (let cy = Math.floor(r.y / s); cy <= Math.floor((r.y + r.h) / s); cy++) visit(`${cx} ${cy}`);
    }
  }

  /** In the order they were given. */
  in(area: Rect): T[] {
    const found = new Set<number>();
    this.each(area, (key) => this.squares.get(key)?.forEach((i) => !found.has(i) && overlaps(this.items[i], area) && found.add(i)));
    return [...found].sort((a, b) => a - b).map((i) => this.items[i]);
  }

  at(x: number, y: number): T | undefined {
    return this.in({ x, y, w: 0.01, h: 0.01 })[0];
  }
}

// ---------- lines ----------

/** A line as numbers: the start, then for each piece a bend point and an end (the same for a straight piece). */
export interface Strand {
  curve: Curve;
  at: Float32Array;
  bounds: Rect;
}

export function strand(curve: Curve): Strand {
  const at: number[] = [];
  // Megabytes of text on a big map, so no regular expression here.
  const { d } = curve;
  for (let i = 0, end; i < d.length; i = end) {
    for (end = i + 1; end < d.length && d.charCodeAt(end) < 65; ) end++;
    const n = d.slice(i + 1, end).split(' ');
    if (d[i] === 'L') at.push(+n[0], +n[1]);
    for (const x of n) at.push(+x);
  }
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < at.length; i += 2) {
    x1 = Math.min(x1, at[i]);
    x2 = Math.max(x2, at[i]);
    y1 = Math.min(y1, at[i + 1]);
    y2 = Math.max(y2, at[i + 1]);
  }
  return { curve, at: Float32Array.from(at), bounds: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } };
}

/** Whether the piece that ends at `i` can be seen in the area. A little generous: it has a width and an arrow. */
function pieceIn({ at }: Strand, i: number, a: Rect): boolean {
  const pad = 14;
  const [x0, y0, bx, by, x, y] = [at[i - 4], at[i - 3], at[i - 2], at[i - 1], at[i], at[i + 1]];
  return Math.max(x0, bx, x) >= a.x - pad && Math.min(x0, bx, x) <= a.x + a.w + pad && Math.max(y0, by, y) >= a.y - pad && Math.min(y0, by, y) <= a.y + a.h + pad;
}

/** Asks piece by piece, so a line that only passes through counts, and one that goes around does not. */
export function crosses(s: Strand, area: Rect): boolean {
  const b = s.bounds;
  if (b.x > area.x + area.w + 14 || b.y > area.y + area.h + 14 || b.x + b.w < area.x - 14 || b.y + b.h < area.y - 14) return false;
  for (let i = 4; i < s.at.length; i += 4) if (pieceIn(s, i, area)) return true;
  return false;
}

type Pen = Pick<CanvasRenderingContext2D, 'moveTo' | 'lineTo' | 'quadraticCurveTo'>;

/** Draws only the pieces in the area: a line can be twenty screens long, and dashes are costly. */
export function trace(pen: Pen, s: Strand, area: Rect): void {
  const { at } = s;
  let down = false;
  for (let i = 4; i < at.length; i += 4) {
    if (!pieceIn(s, i, area)) {
      down = false;
      continue;
    }
    if (!down) pen.moveTo(at[i - 4], at[i - 3]);
    down = true;
    if (at[i - 2] === at[i] && at[i - 1] === at[i + 1]) pen.lineTo(at[i], at[i + 1]);
    else pen.quadraticCurveTo(at[i - 2], at[i - 1], at[i], at[i + 1]);
  }
}

/** The arrowheads of a line: where each one stands and which way it points. */
export function heads({ at, curve }: Strand): { x: number; y: number; angle: number }[] {
  const n = at.length;
  const out: { x: number; y: number; angle: number }[] = [];
  const add = (x: number, y: number, fromX: number, fromY: number) => out.push({ x, y, angle: Math.atan2(y - fromY, x - fromX) });
  if (curve.startArrow) add(at[0], at[1], at[2], at[3]);
  // The last piece is straight: its bend point is its end, so look at where it starts.
  if (curve.endArrow) add(at[n - 2], at[n - 1], at[n - 6], at[n - 5]);
  return out;
}

export type Level = 'main' | 'detail';
export function lineStyle({ link }: Curve, level: Level): { kind: 'nav' | 'data' | 'call'; ai: boolean; width: number } {
  return {
    kind: link.kind === 'nav' ? 'nav' : link.to.startsWith('db') ? 'data' : 'call',
    ai: link.ai,
    width: level === 'main' ? Math.min(4.5, 2 + Math.log2(link.count) * 0.4) : Math.min(4, 1.3 + Math.log2(link.count) * 0.5),
  };
}
