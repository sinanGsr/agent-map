import { describe, expect, it } from 'vitest';
import type { Curve } from '../webview/flow/layout';
import { covers, crosses, Grid, grow, heads, isBig, readable, seenBy, strand, trace } from '../webview/flow/visible';

const curve = (d: string, over: Partial<Curve> = {}): Curve => ({
  link: { from: 'fe:a', to: 'be:b', kind: 'call', op: 'read', ai: false, count: 1 }, d, startArrow: false, endArrow: true, ...over,
});
const window_ = { x: 0, y: 0, w: 100, h: 100 };

describe('what is on the screen', () => {
  it('leaves small maps alone', () => {
    expect(isBig(300, 500)).toBe(false);
    expect(isBig(301, 0)).toBe(true);
    expect(isBig(80, 3000)).toBe(true);
  });

  it('knows the part of the map a camera shows', () => {
    const seen = seenBy({ x: -100, y: 50, z: 0.5 }, { w: 400, h: 200 });
    expect(seen).toEqual({ x: 200, y: -100, w: 800, h: 400 });
    expect(covers(grow(seen, 0.1), seen)).toBe(true);
    expect(covers(seen, grow(seen, 0.1))).toBe(false);
  });

  it('does not switch between blocks and cards on a tiny zoom', () => {
    expect(readable(0.53, false)).toBe(false);
    expect(readable(0.53, true)).toBe(true);
    expect(readable(0.4, true)).toBe(false);
  });
});

describe('Grid', () => {
  const items = Array.from({ length: 400 }, (_, i) => ({ x: (i % 20) * 100, y: Math.floor(i / 20) * 100, w: 80, h: 80, i }));
  const grid = new Grid(items, 250);

  it('finds the same as looking at every item, in the same order', () => {
    for (const area of [{ x: 0, y: 0, w: 1, h: 1 }, { x: 333, y: 777, w: 420, h: 90 }, { x: -500, y: -500, w: 5000, h: 5000 }, { x: 81, y: 81, w: 18, h: 18 }]) {
      const want = items.filter((r) => r.x < area.x + area.w && area.x < r.x + r.w && r.y < area.y + area.h && area.y < r.y + r.h);
      expect(grid.in(area)).toEqual(want);
    }
  });

  it('finds an item larger than its squares once', () => {
    const big = { x: -300, y: -300, w: 2000, h: 2000 };
    expect(new Grid([big], 100).in({ x: 0, y: 0, w: 900, h: 900 })).toEqual([big]);
  });

  it('finds what is under a point', () => {
    expect(grid.at(150, 250)?.i).toBe(41);
    expect(grid.at(90, 90)).toBeUndefined();
  });
});

describe('lines', () => {
  it('sees a line that only passes through, with both ends outside', () => {
    expect(crosses(strand(curve('M-500 50L500 50')), window_)).toBe(true);
    expect(crosses(strand(curve('M-500 -500L50 -500Q60 -500 60 -490L60 700')), window_)).toBe(true);
  });

  it('does not see a line that goes around the window', () => {
    const around = strand(curve('M-500 50L-500 -400Q-500 -410 -490 -410L500 -410L500 50'));
    expect(covers(around.bounds, { x: 0, y: -100, w: 100, h: 100 })).toBe(true);
    expect(crosses(around, window_)).toBe(false);
  });

  it('draws only the pieces in the window, and starts again after a gap', () => {
    const calls: string[] = [];
    const pen = { moveTo: (x: number, y: number) => calls.push(`M${x},${y}`), lineTo: (x: number, y: number) => calls.push(`L${x},${y}`), quadraticCurveTo: (...n: number[]) => calls.push(`Q${n}`) };
    trace(pen, strand(curve('M-500 20L500 20L500 80L-500 80')), window_);
    expect(calls).toEqual(['M-500,20', 'L500,20', 'M500,80', 'L-500,80']);
    calls.length = 0;
    trace(pen, strand(curve('M10 10L40 10Q50 10 50 20L50 90')), window_);
    expect(calls).toEqual(['M10,10', 'L40,10', 'Q50,10,50,20', 'L50,90']);
  });

  it('points arrows the way the line goes, also at its start', () => {
    const [start, end] = heads(strand(curve('M0 0L0 40Q0 50 10 50L90 50', { startArrow: true })));
    expect(start).toMatchObject({ x: 0, y: 0 });
    expect(start.angle).toBeCloseTo(-Math.PI / 2); // up, away from the line
    expect(end).toEqual({ x: 90, y: 50, angle: 0 });
  });
});
