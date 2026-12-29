import { describe, expect, it } from 'vitest';
import type { FlowGraph, FlowNode, Lane } from '../src/shared/flow';
import { curves, layout, mainLines, type Curve, type Rect, type Scene } from '../webview/flow/layout';
import { route, toPath, type Pt, type Row, type Spot } from '../webview/flow/route';
import { assignTracks } from '../webview/flow/routeTracks';

/** Small repeatable random numbers. */
const dice = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

/** A made-up app: tables, routes, screens, with links of every kind, also past the backend and inside a box. */
function app(seed: number, sizes: Record<Lane, number>, groups: Record<Lane, number>, links: number): FlowGraph {
  const rnd = dice(seed);
  const pick = <T,>(list: T[]) => list[Math.floor(rnd() * list.length)];
  const kind = { db: 'table', be: 'endpoint', fe: 'screen' } as const;
  const nodes = (['db', 'be', 'fe'] as const).flatMap((lane) => [...Array(sizes[lane])].map((_, i): FlowNode => ({
    id: `${lane}:${i}`, lane, kind: kind[lane], label: `${lane}${i}`, sub: i % 2 ? 'Firestore' : 'Realtime DB', group: `g${Math.floor(rnd() * groups[lane])}`, file: '', line: 1,
    device: rnd() > 0.4 ? 'phone' : 'browser', columns: lane === 'db' ? [...Array(i % 7)].map((_, c) => ({ name: `c${c}` })) : undefined,
  })));
  const of = (lane: Lane) => nodes.filter((n) => n.lane === lane);
  const seen = new Set<string>();
  const edges: FlowGraph['edges'] = [];
  for (let i = 0; i < links; i++) {
    const r = rnd();
    const [a, b, k] = r < 0.35 ? (['be', 'db', 'data'] as const) : r < 0.7 ? (['fe', 'be', 'call'] as const) : r < 0.8 ? (['fe', 'db', 'data'] as const) : (['fe', 'fe', 'nav'] as const);
    const [from, to] = [pick(of(a)).id, pick(of(b)).id];
    if (from === to || seen.has(from + to)) continue;
    seen.add(from + to);
    edges.push({ from, to, kind: k, op: pick(['read', 'write', 'both'] as const), source: rnd() < 0.05 ? 'ai' : 'code', file: '', line: 1 });
  }
  return { roots: [], nodes, edges, owners: {}, ownerIds: [], fileCount: 0 };
}

const SMALL = app(1, { db: 6, be: 9, fe: 20 }, { db: 2, be: 3, fe: 5 }, 70);
const MIDDLE = app(2, { db: 40, be: 90, fe: 80 }, { db: 9, be: 16, fe: 17 }, 420);
const NO_BACKEND: FlowGraph = (() => {
  const g = app(3, { db: 5, be: 1, fe: 24 }, { db: 1, be: 1, fe: 6 }, 90);
  return { ...g, nodes: g.nodes.filter((n) => n.lane !== 'be'), edges: g.edges.filter((e) => !(e.from + e.to).includes('be:')) };
})();
const GRAPHS = { SMALL, MIDDLE, NO_BACKEND };

/** Points along the path as it is drawn, corners included. */
function samples(d: string): Pt[] {
  const out: Pt[] = [];
  let at: Pt = { x: 0, y: 0 };
  for (const [, cmd, args] of d.matchAll(/([MLQ])([^MLQ]*)/g)) {
    const n = args.trim().split(/\s+/).map(Number);
    const to = { x: n[n.length - 2], y: n[n.length - 1] };
    const via = cmd === 'Q' ? { x: n[0], y: n[1] } : { x: (at.x + to.x) / 2, y: (at.y + to.y) / 2 };
    const steps = cmd === 'M' ? 0 : Math.max(2, Math.ceil(Math.hypot(to.x - at.x, to.y - at.y) / 4));
    for (let i = 0; i <= steps; i++) {
      const t = steps ? i / steps : 1;
      out.push({ x: (1 - t) ** 2 * at.x + 2 * t * (1 - t) * via.x + t * t * to.x, y: (1 - t) ** 2 * at.y + 2 * t * (1 - t) * via.y + t * t * to.y });
    }
    at = to;
  }
  return out;
}

const inRect = (p: Pt, r: Rect) => p.x > r.x + 0.5 && p.x < r.x + r.w - 0.5 && p.y > r.y + 0.5 && p.y < r.y + r.h - 0.5;

/** Every line that runs under a card, or under a box it has no end in. */
function hidden(scene: Scene, lines: Curve[], wholeBoxes: boolean): string[] {
  const boxOf = new Map(scene.boxes.flatMap((b) => [[b.id, b.id] as const, ...b.members.map((n) => [n.id, b.id] as const)]));
  const bad: string[] = [];
  for (const { link, d } of lines) {
    const own = new Set([boxOf.get(link.from), boxOf.get(link.to)]);
    const walls: (Rect & { id: string })[] = [...scene.boxes.filter((b) => wholeBoxes || !own.has(b.id)), ...scene.cards];
    const path = samples(d);
    for (const w of walls) if (path.some((p) => inRect(p, w))) bad.push(`${link.from} -> ${link.to} under ${w.id}`);
  }
  return bad;
}

describe('flow lines', () => {
  for (const [name, graph] of Object.entries(GRAPHS)) {
    for (const fold of [true, false]) {
      it(`never run under a card or a foreign box (${name}, ${fold ? 'folded' : 'every card'})`, () => {
        const scene = layout(graph, { fold, merge: fold, keepEmpty: true });
        const lines = curves(scene);
        expect(lines).toHaveLength(scene.links.length);
        expect(hidden(scene, lines, fold)).toEqual([]);
        expect(hidden(scene, mainLines(scene) ?? [], true)).toEqual([]);
      });
    }
  }

  it('start and end on the edge of their own cards', () => {
    const scene = layout(SMALL, { fold: false, keepEmpty: true });
    const cards = new Map(scene.cards.map((c) => [c.id, c]));
    for (const { link, d } of curves(scene)) {
      const pts = samples(d);
      const [first, last] = link.kind === 'nav' ? [link.from, link.to] : [link.to, link.from]; // data side first
      for (const [p, id] of [[pts[0], first], [pts[pts.length - 1], last]] as const) {
        const c = cards.get(id)!;
        const dx = Math.min(Math.abs(p.x - c.x), Math.abs(p.x - c.x - c.w));
        const dy = Math.min(Math.abs(p.y - c.y), Math.abs(p.y - c.y - c.h));
        expect(Math.min(dx, dy)).toBeLessThan(0.2);
        expect(p.x > c.x - 0.2 && p.x < c.x + c.w + 0.2 && p.y > c.y - 0.2 && p.y < c.y + c.h + 0.2).toBe(true);
      }
    }
  });

  it('keep different bundles apart, and one bundle together', () => {
    const rows: Row[] = [{ y: 0, h: 50, gutters: [[0, 20], [120, 160], [260, 300]] }, { y: 200, h: 50, gutters: [[0, 20], [120, 160], [260, 300]] }];
    const spot = (id: string, x: number, row: number): [string, Spot] => [id, { id, x, y: rows[row].y, w: 100, h: 50, row }];
    const spots = new Map([spot('a', 20, 0), spot('b', 160, 0), spot('c', 20, 1), spot('d', 160, 1)]);
    const wires = [{ from: 'a', to: 'c', kind: 'x' }, { from: 'a', to: 'd', kind: 'x' }, { from: 'b', to: 'c', kind: 'y' }, { from: 'b', to: 'd', kind: 'y' }];
    const { paths, tracks } = route(rows, spots, wires, { pitch: 10 });
    expect(paths[0][0]).toEqual(paths[1][0]); // one trunk out of a
    expect(paths[2][0]).toEqual(paths[3][0]);
    expect(tracks[1]).toBe(2);
    const flat = (p: Pt[]) => p.slice(1).flatMap((q, i) => (Math.abs(q.y - p[i].y) < 0.01 ? [q.y] : []));
    const [x, y] = [new Set([...flat(paths[0]), ...flat(paths[1])]), new Set([...flat(paths[2]), ...flat(paths[3])])];
    expect([...x].some((v) => y.has(v))).toBe(false);
  });

  it('do not lie on top of a line of another bundle in the overview', () => {
    const scene = layout(MIDDLE, { fold: true, merge: true, keepEmpty: true });
    // Straight pieces of two lines on the same x or y, for longer than a crossing.
    const pieces = mainLines(scene)!.flatMap(({ link, d }) => {
      const n = d.split(/[MLQ]/).filter(Boolean).map((s) => s.split(' ').map(Number));
      return n.slice(1).flatMap((q, i) => {
        const p = n[i].slice(-2);
        return q.length === 2 ? [{ link, x1: Math.min(p[0], q[0]), x2: Math.max(p[0], q[0]), y1: Math.min(p[1], q[1]), y2: Math.max(p[1], q[1]) }] : [];
      });
    });
    const clash = pieces.flatMap((p, i) => pieces.slice(i + 1).filter((q) => {
      const shared = [p.link.from, p.link.to].some((id) => id === q.link.from || id === q.link.to);
      const w = Math.min(p.x2, q.x2) - Math.max(p.x1, q.x1);
      const h = Math.min(p.y2, q.y2) - Math.max(p.y1, q.y1);
      return !shared && ((w > 12 && h > -3) || (h > 12 && w > -3));
    }).map((q) => `${p.link.from}>${p.link.to} on ${q.link.from}>${q.link.to}`));
    expect(clash).toEqual([]);
  });

  it('round their corners, and stay straight where they can', () => {
    expect(toPath([{ x: 0, y: 0 }, { x: 0, y: 50 }], 8)).toBe('M0 0L0 50');
    expect(toPath([{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 40, y: 50 }], 8)).toBe('M0 0L0 42Q0 50 8 50L40 50');
  });
});

describe('big maps', () => {
  // 3 links per card, more lines than the layout counts, so its channels are crowded.
  const BIG = app(5, { db: 60, be: 700, fe: 700 }, { db: 9, be: 40, fe: 40 }, 5000);

  it('keep their lines off the cards as well', () => {
    const scene = layout(BIG, { fold: false, keepEmpty: true });
    expect(scene.links.length).toBeGreaterThan(4000);
    expect(hidden(scene, curves(scene).filter((_, i) => i % 200 === 0), false)).toEqual([]);
  });

  it('do not hang: no step compares everything with everything', () => {
    const start = performance.now();
    const scene = layout(BIG, { fold: false, keepEmpty: true });
    for (const c of curves(scene)) expect(c.d.length).toBeGreaterThan(0);
    // Takes about 0.1 s; the limit only has to catch a quadratic loop, also on a slow test machine.
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it('draw the same lines from a copy of the scene, which has no routes kept from the layout', () => {
    const scene = layout(MIDDLE, { fold: false, keepEmpty: true });
    expect(curves({ ...scene }).map((c) => c.d)).toEqual(curves(scene).map((c) => c.d));
    expect(mainLines({ ...scene })!.map((c) => c.d)).toEqual(mainLines(scene)!.map((c) => c.d));
  });

  it('put a line on the track below the lowest one it touches', () => {
    const rnd = dice(9);
    const buses = [...Array(400)].map(() => {
      const lo = Math.floor(rnd() * 300) * 7;
      const hi = lo + 1 + Math.floor(rnd() ** 3 * 150) * 7;
      return { lo, hi, up: [lo], down: [hi] };
    });
    const { order, at, tracks } = assignTracks(buses, 7);
    const plain: number[] = [];
    order.forEach((b, i) => plain.push(order.slice(0, i).reduce((t, o, j) => (o.lo < b.hi + 7 && b.lo < o.hi + 7 ? Math.max(t, plain[j] + 1) : t), 0)));
    expect(at).toEqual(plain);
    expect(tracks).toBe(Math.max(...plain) + 1);
  });
});

describe('few tables', () => {
  it('stand in one box when every table is drawn', () => {
    const scene = layout(SMALL, { fold: false, keepEmpty: true });
    const db = scene.boxes.filter((b) => b.lane === 'db');
    expect(db).toHaveLength(1);
    expect(db[0].title).toBe('Realtime DB + Firestore');
    expect(layout(MIDDLE, { fold: false, keepEmpty: true }).boxes.filter((b) => b.lane === 'db').length).toBeGreaterThan(1);
  });
});
