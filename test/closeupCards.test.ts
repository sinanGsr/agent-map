import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FlowGraph, FlowNode, Lane } from '../src/shared/flow';
import type { MapStep } from '../webview/flow/agentQueue';
import { closeBody, closeSize } from '../webview/flow/closeupCards';
import type { Child } from '../webview/flow/dom';
import { curves, layout, type Rect } from '../webview/flow/layout';

const node = (lane: Lane, id: string, more: Partial<FlowNode> = {}): FlowNode => ({
  id: `${lane}:${id}`, lane, kind: lane === 'db' ? 'table' : lane === 'be' ? 'endpoint' : 'screen', label: id, sub: '', group: 'g', file: `api/${id}.ts`, line: 1, ...more,
});
const edit = (more: Partial<MapStep>): MapStep => ({ id: 's', phase: 'end', action: 'edit', file: 'api/src/users.ts', ...more });

// Just enough of a page for h(): elements that remember their class and children.
class El {
  cls = '';
  children: (El | string)[] = [];
  constructor(public tag: string) {}
  setAttribute(k: string, v: string) { if (k === 'class') this.cls = v; }
  append(c: El | string) { this.children.push(c); }
  get text(): string { return this.children.map((c) => (typeof c === 'string' ? c : c.text)).join(''); }
  all(test: (e: El) => boolean): El[] {
    return [...(test(this) ? [this] : []), ...this.children.flatMap((c) => (typeof c === 'string' ? [] : c.all(test)))];
  }
}
const g = globalThis as { document?: unknown };
beforeAll(() => void (g.document = { createElement: (tag: string) => new El(tag) }));
afterAll(() => void delete g.document);

const card = (n: FlowNode, e: MapStep) => {
  const root = new El('div');
  for (const c of closeBody(n, e) as Child[]) if (c) root.append(c as unknown as El);
  return root;
};
const code = (n: FlowNode, e: MapStep) => card(n, e).all((x) => x.cls === 'code').flatMap((x) => x.children.map((l) => (l as El).text));

describe('a changed route', () => {
  const put = node('be', '/users/:id', { method: 'PUT' });

  it('leaves unchanged cards as they are, and makes a changed screen high enough for all of it', () => {
    expect(closeSize(put, undefined)).toBeUndefined();
    const form = (fields: number) => ({ ...node('fe', 'Profile'), wire: Array.from({ length: fields }, (_, i) => ({ kind: 'input' as const, label: `Field ${i}` })) });
    expect(closeSize(form(2), edit({}))).toEqual({ w: 214, h: 178 });
    expect(closeSize(form(8), edit({}))).toEqual({ w: 214, h: 178 + 8 * 24 + 4 - 116 });
    expect(closeSize(form(90), edit({}))!.h).toBeLessThan(420);
  });

  it('shows the file and the change, moved to the left', () => {
    const e = edit({ before: '    a();\n    b();', after: '    a();\n\t\tif (x) c();\n      <b>d</b>', added: 2, removed: 1 });
    expect(code(put, e)).toEqual([' a();', '-b();', '+if (x) c();', '+  <b>d</b>']);
    expect(card(put, e).all((x) => x.cls === 'where')[0].text).toBe('users.ts+2−1');
    expect(card(put, e).all((x) => x.cls === 'm PUT')).toHaveLength(1);
  });

  it('says how many lines changed when nothing else is known', () => {
    const where = (lines: number) => card(put, edit({ lines })).all((x) => x.cls === 'where')[0].text;
    expect(where(5)).toBe('users.ts5 lines changed');
    expect(where(1)).toBe('users.ts1 line changed');
    expect(code(put, edit({ lines: 5 }))).toEqual([]);
    expect(closeSize(put, edit({ lines: 5 }))).toEqual({ w: 250, h: 52 });
  });

  it('keeps to 7 lines, with both sides of a big change and no context', () => {
    const many = (c: string) => [...Array(20)].map((_, i) => `${c}${i}`).join('\n');
    const lines = code(put, edit({ before: `same\n${many('a')}`, after: `same\n${many('b')}` }));
    expect(lines.map((l) => l[0]).join('')).toBe('---++++');
    expect(code(put, edit({ after: many('b') })).join()).toBe('+b0,+b1,+b2,+b3,+b4,+b5,+b6');
  });

  it('is as high as its lines, and shows no code when the cut-off texts are equal', () => {
    expect(closeSize(put, edit({ before: 'a', after: 'b' }))).toEqual({ w: 340, h: 52 + 14 + 2 * 15 });
    expect(closeSize(put, edit({ before: 'a', after: 'a' }))).toEqual({ w: 250, h: 52 });
  });
});

describe('a changed table', () => {
  const users = node('db', 'users', { columns: [...[...Array(12)].map((_, i) => ({ name: `c${i}` })), { name: 'phone_number', type: 'text' }] });
  const rows = (e: MapStep) => card(users, e).all((x) => x.tag === 'li');

  it('marks the columns of the change and never hides them', () => {
    const e = edit({ before: "c1: text('c1'),", after: "c1: text('c1'),\nphoneNumber: text()," });
    expect(rows(e).map((r) => r.text)).toEqual([...[...Array(9)].map((_, i) => `c${i}`), 'phone_numbertext', '+3 more']);
    expect(rows(e).filter((r) => r.cls === 'touched').map((r) => r.text)).toEqual(['phone_numbertext']);
    expect(code(users, e)).toEqual([]);
    expect(closeSize(users, e)).toEqual({ w: 220, h: 52 + 3 + 11 * 15 });
  });

  it('shows the code when no column is in it', () => {
    const e = edit({ before: 'index(a)', after: 'index(b)' });
    expect(code(users, e)).toEqual(['-index(a)', '+index(b)']);
    expect(rows(e)).toHaveLength(11);
    expect(closeSize(users, e)!.w).toBe(340);
  });
});

describe('cards of different sizes in one box', () => {
  const nodes = (['db', 'be', 'fe'] as const).flatMap((lane) => [...Array(lane === 'be' ? 13 : 11)].map((_, i) => node(lane, String(i), { device: i % 3 ? 'phone' : 'browser' })));
  const edges: FlowGraph['edges'] = [];
  const link = (from: string, to: string, kind: 'data' | 'call' | 'nav') => edges.push({ from, to, kind, op: 'both', source: 'code', file: '', line: 1 });
  for (let i = 0; i < 13; i++) {
    link(`be:${i}`, `db:${(i * 7) % 11}`, 'data');
    link(`fe:${i % 11}`, `be:${(i * 5) % 13}`, 'call');
    // Inside a box: next to each other, one line on, and past a line.
    link(`fe:${i % 11}`, `fe:${(i * 3 + 1) % 11}`, 'nav');
  }
  const graph: FlowGraph = { roots: [], nodes, edges: edges.filter((e) => e.from !== e.to), owners: {}, ownerIds: [], fileCount: 0 };
  // Every third card, in changing sizes; 'fe' too, as the layout does not care which ones.
  const size = (n: FlowNode) => {
    const i = Number(n.label);
    return i % 3 === 1 ? { w: 220 + 60 * (i % 2), h: 52 + 31 * (i % 5) } : undefined;
  };
  const scene = layout(graph, { fold: false, keepEmpty: true, size });
  const apart = (a: Rect, b: Rect) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
  const inside = (a: Rect, b: Rect) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

  it('do not overlap and stay in their box', () => {
    for (const [i, a] of scene.cards.entries()) for (const b of scene.cards.slice(i + 1)) expect(apart(a, b), `${a.id} ${b.id}`).toBe(true);
    for (const b of scene.boxes) for (const n of b.members) expect(inside(scene.cards.find((c) => c.id === n.id)!, b), n.id).toBe(true);
    for (const c of scene.cards) if (size(c.node!)) expect({ w: c.w, h: c.h }).toEqual(size(c.node!));
  });

  it('have lines that end on their edge and run under no card', () => {
    const at = new Map(scene.cards.map((c) => [c.id, c]));
    for (const { link, d } of curves(scene)) {
      // Corners cut the way: the points before and after one are enough, the pieces between them are straight.
      const pts = [...d.matchAll(/[ML]([\d.-]+) ([\d.-]+)|Q[\d.-]+ [\d.-]+ ([\d.-]+) ([\d.-]+)/g)].map((m) => ({ x: Number(m[1] ?? m[3]), y: Number(m[2] ?? m[4]) }));
      const ends = link.kind === 'nav' ? [link.from, link.to] : [link.to, link.from];
      [pts[0], pts[pts.length - 1]].forEach((p, i) => {
        const c = at.get(ends[i])!;
        const edge = Math.min(Math.abs(p.x - c.x), Math.abs(p.x - c.x - c.w), Math.abs(p.y - c.y), Math.abs(p.y - c.y - c.h));
        expect(edge, `${link.from} ${link.to}`).toBeLessThan(0.2);
        expect(p.x > c.x - 0.2 && p.x < c.x + c.w + 0.2 && p.y > c.y - 0.2 && p.y < c.y + c.h + 0.2).toBe(true);
      });
      for (let i = 1; i < pts.length; i++) {
        const [a, b] = [pts[i - 1], pts[i]];
        const piece = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
        for (const c of scene.cards) expect(apart(piece, { x: c.x + 0.5, y: c.y + 0.5, w: c.w - 1, h: c.h - 1 }), `${link.from} -> ${link.to} under ${c.id}`).toBe(true);
      }
    }
  });
});

describe('columns of a changed table', () => {
  const table = { ...node('db', 'users'), columns: ['id', 'text', 'phone', 'org_id'].map((name) => ({ name })) };
  const marked = (after: string) => card(table, edit({ before: '', after })).all((x) => x.cls === 'touched').map((x) => x.text);
  it('are marked where they are defined, not where they are mentioned', () => {
    expect(marked('ALTER TABLE users ADD COLUMN org_id uuid REFERENCES orgs(id);')).toEqual(['org_id']);
    expect(marked('  phone text,')).toEqual(['phone']);
    expect(marked("  t.string('phone');")).toEqual(['phone']);
    expect(marked("addColumn('users', 'phone', x)")).toEqual(['phone']);
    expect(marked('ALTER TABLE users DROP COLUMN phone;')).toEqual([]);
  });
});
