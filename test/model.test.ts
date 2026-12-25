import { describe, expect, it } from 'vitest';
import { buildTree, fileWeight } from '../src/model/tree';
import { layoutTree, squarify } from '../webview/treemap';

describe('buildTree', () => {
  it('nests files into folders and sums weights', () => {
    const root = buildTree([
      { path: 'a/x.ts', bytes: 100 },
      { path: 'a/y.ts', bytes: 100 },
      { path: 'b.ts', bytes: 100 },
    ]);
    expect(root.children!.map((c) => c.name).sort()).toEqual(['a', 'b.ts']);
    expect(root.weight).toBeCloseTo(fileWeight(100) * 3);
  });

  it('collapses single-child folder chains', () => {
    const root = buildTree([
      { path: 'lib/src/models/boat.dart', bytes: 10 },
      { path: 'lib/src/models/user.dart', bytes: 10 },
    ]);
    expect(root.children![0].name).toBe('lib/src/models');
    expect(root.children![0].path).toBe('lib/src/models');
  });
});

describe('squarify', () => {
  it('fills the rectangle exactly with proportional areas', () => {
    const items = [6, 6, 4, 3, 2, 2, 1].map((weight) => ({ weight }));
    const out = squarify(items, { x: 0, y: 0, w: 600, h: 400 });
    const area = out.reduce((s, o) => s + o.rect.w * o.rect.h, 0);
    expect(out).toHaveLength(7);
    expect(area).toBeCloseTo(600 * 400, 3);
    for (const o of out) {
      expect(o.rect.w * o.rect.h).toBeCloseTo((o.item.weight / 24) * 600 * 400, 3);
    }
  });

  it('ignores zero weights and empty bounds', () => {
    expect(squarify([{ weight: 0 }], { x: 0, y: 0, w: 10, h: 10 })).toEqual([]);
    expect(squarify([{ weight: 1 }], { x: 0, y: 0, w: 0, h: 10 })).toEqual([]);
  });
});

describe('layoutTree', () => {
  it('places every file of a small tree inside the bounds', () => {
    const root = buildTree([
      { path: 'src/a.ts', bytes: 2000 },
      { path: 'src/b.ts', bytes: 500 },
      { path: 'test/a.test.ts', bytes: 800 },
      { path: 'README.md', bytes: 300 },
    ]);
    const placed = layoutTree(root, { x: 0, y: 0, w: 800, h: 600 });
    const files = placed.filter((p) => !p.isFolder).map((p) => p.node.path).sort();
    expect(files).toEqual(['README.md', 'src/a.ts', 'src/b.ts', 'test/a.test.ts']);
    for (const p of placed) {
      expect(p.rect.x).toBeGreaterThanOrEqual(0);
      expect(p.rect.y).toBeGreaterThanOrEqual(0);
      expect(p.rect.x + p.rect.w).toBeLessThanOrEqual(800 + 1e-6);
      expect(p.rect.y + p.rect.h).toBeLessThanOrEqual(600 + 1e-6);
    }
  });
});
