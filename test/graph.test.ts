import { describe, expect, it } from 'vitest';
import { buildTree } from '../src/model/tree';
import { layoutGraph, nodeFor } from '../webview/graphLayout';
import { activityUpTo } from '../webview/replay';

function repo(n: number): { path: string; bytes: number }[] {
  // Deterministic, roughly realistic shape: a few top folders, nested features, many files.
  const out: { path: string; bytes: number }[] = [];
  for (let i = 0; i < n; i++) {
    const top = ['lib', 'test', 'tools', 'docs', 'web'][i % 5];
    const feat = `f${(i * 7) % 40}`;
    const sub = i % 3 === 0 ? `/s${i % 6}` : '';
    out.push({ path: `${top}/${feat}${sub}/file${i}.ts`, bytes: 200 + ((i * 37) % 5000) });
  }
  return out;
}

describe('layoutGraph', () => {
  it('places every file and folder exactly once, with finite coordinates', () => {
    const files = repo(500);
    const g = layoutGraph(buildTree(files));
    for (const f of files) expect(g.index.has(f.path)).toBe(true);
    expect(new Set(g.nodes.map((n) => n.path)).size).toBe(g.nodes.length);
    for (const n of g.nodes) {
      expect(Number.isFinite(n.x + n.y + n.z)).toBe(true);
      expect(Math.hypot(n.x, n.y, n.z)).toBeLessThanOrEqual(g.radius + 1e-6);
    }
  });

  it('puts parents before children, so one pass can walk the tree', () => {
    const g = layoutGraph(buildTree(repo(300)));
    g.nodes.forEach((n, i) => expect(n.parent).toBeLessThan(i));
    expect(g.nodes[0].parent).toBe(-1);
  });

  it('is deterministic regardless of input order', () => {
    const files = repo(200);
    const a = layoutGraph(buildTree(files));
    const b = layoutGraph(buildTree([...files].reverse()));
    for (const n of a.nodes) {
      const m = b.nodes[b.index.get(n.path)!];
      expect(m.x).toBeCloseTo(n.x, 6);
      expect(m.y).toBeCloseTo(n.y, 6);
    }
  });

  it('keeps files of one folder apart (no stacked dots)', () => {
    const files = Array.from({ length: 60 }, (_, i) => ({ path: `a/f${i}.ts`, bytes: 100 }));
    const g = layoutGraph(buildTree(files));
    const pts = g.nodes.filter((n) => !n.isFolder);
    let min = Infinity;
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++)
        min = Math.min(min, Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y, pts[i].z - pts[j].z));
    expect(min).toBeGreaterThan(0.5);
  });

  it('gives each top-level folder its own branch', () => {
    const g = layoutGraph(buildTree(repo(100)));
    expect(g.branches).toBe(5);
    const lib = g.nodes[g.index.get('lib')!];
    const file = g.nodes[g.index.get('lib/f0/s0/file0.ts')!];
    expect(file.branch).toBe(lib.branch);
  });

  it('lays out 10,000 files within the 300 ms budget', () => {
    const tree = buildTree(repo(10_000));
    const t0 = performance.now();
    const g = layoutGraph(tree);
    const ms = performance.now() - t0;
    expect(g.nodes.length).toBeGreaterThan(10_000);
    expect(ms).toBeLessThan(300);
  });

  it('nodeFor falls back to the nearest laid-out folder', () => {
    const g = layoutGraph(buildTree([{ path: 'lib/a.ts', bytes: 1 }, { path: 'lib/b.ts', bytes: 1 }]));
    expect(g.nodes[nodeFor(g, 'lib/gone/x.ts')!].path).toBe('lib');
    expect(nodeFor(g, 'lib/a.ts')).toBe(g.index.get('lib/a.ts'));
  });
});

describe('activityUpTo', () => {
  const trail = [
    { n: 1, path: 'a.ts', action: 'read' as const, lines: 0 },
    { n: 2, path: 'b.ts', action: 'create' as const, lines: 10 },
    { n: 3, path: 'a.ts', action: 'edit' as const, lines: 4 },
    { n: 4, path: 'b.ts', action: 'edit' as const, lines: 2 },
  ];

  it('shows only the first k steps', () => {
    expect(activityUpTo(trail, 1)).toEqual({ 'a.ts': { state: 'read', step: 1, lines: 0 } });
    expect(activityUpTo(trail, 0)).toEqual({});
  });

  it('merges states like the host does (created stays created)', () => {
    const all = activityUpTo(trail, 4);
    expect(all['a.ts']).toEqual({ state: 'edited', step: 3, lines: 4 });
    expect(all['b.ts']).toEqual({ state: 'created', step: 4, lines: 12 });
  });
});
