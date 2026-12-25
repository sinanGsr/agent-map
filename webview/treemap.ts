// Squarified treemap layout (Bruls, Huizing, van Wijk). Pure functions, unit-tested.
import type { TreeNode } from '../src/shared/messages';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Placed {
  node: TreeNode;
  rect: Rect;
  depth: number;
  isFolder: boolean;
}

/** Split `r` into one rectangle per item, area proportional to weight, aspect ratios near 1. */
export function squarify<T extends { weight: number }>(
  items: T[],
  r: Rect,
): { item: T; rect: Rect }[] {
  const out: { item: T; rect: Rect }[] = [];
  const positive = items.filter((i) => i.weight > 0);
  const total = positive.reduce((s, i) => s + i.weight, 0);
  if (total <= 0 || r.w <= 0 || r.h <= 0) return out;

  const scale = (r.w * r.h) / total;
  const sorted = [...positive].sort((a, b) => b.weight - a.weight);
  let rect = { ...r };
  let row: T[] = [];

  const worst = (areas: number[], side: number): number => {
    if (areas.length === 0) return Infinity;
    const s = areas.reduce((a, b) => a + b, 0);
    const max = Math.max(...areas);
    const min = Math.min(...areas);
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
  };

  let i = 0;
  while (i < sorted.length) {
    const side = Math.min(rect.w, rect.h);
    const rowAreas = row.map((x) => x.weight * scale);
    const next = sorted[i].weight * scale;
    if (row.length === 0 || worst([...rowAreas, next], side) <= worst(rowAreas, side)) {
      row.push(sorted[i]);
      i++;
    } else {
      rect = layoutRow(row, rect, scale, out);
      row = [];
    }
  }
  if (row.length) layoutRow(row, rect, scale, out);
  return out;
}

function layoutRow<T extends { weight: number }>(
  row: T[],
  rect: Rect,
  scale: number,
  out: { item: T; rect: Rect }[],
): Rect {
  const areas = row.map((x) => x.weight * scale);
  const sum = areas.reduce((a, b) => a + b, 0);
  if (rect.w >= rect.h) {
    // Short side is the height: stack the row as a column on the left.
    const colW = sum / rect.h;
    let y = rect.y;
    row.forEach((item, k) => {
      const h = areas[k] / colW;
      out.push({ item, rect: { x: rect.x, y, w: colW, h } });
      y += h;
    });
    return { x: rect.x + colW, y: rect.y, w: rect.w - colW, h: rect.h };
  }
  // Short side is the width: lay the row across the top.
  const rowH = sum / rect.w;
  let x = rect.x;
  row.forEach((item, k) => {
    const w = areas[k] / rowH;
    out.push({ item, rect: { x, y: rect.y, w, h: rowH } });
    x += w;
  });
  return { x: rect.x, y: rect.y + rowH, w: rect.w, h: rect.h - rowH };
}

export const HEADER = 14; // px reserved for a folder label
const PAD = 2;
const MIN_DRAW = 3; // px: don't descend into rectangles smaller than this

/** Lay out the whole tree. Folders come before their children in the output. */
export function layoutTree(root: TreeNode, bounds: Rect): Placed[] {
  const out: Placed[] = [];
  const visit = (node: TreeNode, rect: Rect, depth: number) => {
    const isFolder = !!node.children;
    if (node.path !== '') out.push({ node, rect, depth, isFolder });
    if (!isFolder || rect.w < MIN_DRAW * 2 || rect.h < MIN_DRAW * 2) return;

    const showHeader = node.path !== '' && rect.h > HEADER * 2 && rect.w > 40;
    const inner: Rect = {
      x: rect.x + PAD,
      y: rect.y + PAD + (showHeader ? HEADER : 0),
      w: rect.w - PAD * 2,
      h: rect.h - PAD * 2 - (showHeader ? HEADER : 0),
    };
    for (const { item, rect: r } of squarify(node.children!, inner)) {
      if (r.w >= MIN_DRAW && r.h >= MIN_DRAW) visit(item, r, depth + 1);
    }
  };
  visit(root, bounds, 0);
  return out;
}
