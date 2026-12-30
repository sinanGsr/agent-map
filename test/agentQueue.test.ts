import { describe, expect, it } from 'vitest';
import type { AgentStep } from '../src/shared/chat';
import { cameraFor } from '../webview/flow/agentFollow';
import { AgentQueue } from '../webview/flow/agentQueue';
import { TrailFeed } from '../webview/flow/agentTrail';
import { result, say } from '../webview/flow/agentWords';

const start = (id: string, action: AgentStep['action'], more: Partial<AgentStep> = {}): AgentStep => ({ id, phase: 'start', action, ...more });
const end = (id: string, action: AgentStep['action'], more: Partial<AgentStep> = {}): AgentStep => ({ id, phase: 'end', action, ok: true, ...more });

/** Plays messages at their times and tells what was shown when, driven by wakeIn like the real one. */
function play(script: [number, AgentStep][], until = 20_000): string[] {
  const q = new AgentQueue();
  const out: string[] = [];
  let i = 0;
  let wake = Infinity;
  for (let guard = 0; guard < 2000; guard++) {
    const at = Math.min(i < script.length ? script[i][0] : Infinity, wake);
    if (at > until) return out;
    while (i < script.length && script[i][0] <= at) q.push(script[i++][1]);
    for (let t = q.next(at); t; t = q.next(at)) out.push(`${at} ${t.kind} ${t.step.action} ${t.step.id}`);
    const w = q.wakeIn(at);
    wake = w === undefined ? Infinity : at + Math.max(1, w);
  }
  throw new Error('never rests');
}
const when = (log: string[], what: string) => Number(log.find((l) => l.endsWith(what))?.split(' ')[0]);

describe('AgentQueue', () => {
  it('gives a fast step its moment and then rests', () => {
    const log = play([[0, start('a', 'read')], [5, end('a', 'read')], [10, start('b', 'edit')], [15, end('b', 'edit')], [20, end('d', 'done')]]);
    expect(log.map((l) => l.replace(/^\d+ /, ''))).toEqual(['start read a', 'end read a', 'start edit b', 'end edit b', 'start done d']);
    expect(when(log, 'start edit b')).toBeGreaterThanOrEqual(500);
  });
  it('drops reads first and is never far behind', () => {
    const script: [number, AgentStep][] = [];
    for (let i = 0; i < 40; i++) script.push([i * 20, start(`r${i}`, i % 10 === 5 ? 'edit' : 'read')], [i * 20 + 5, end(`r${i}`, i % 10 === 5 ? 'edit' : 'read')]);
    script.push([800, end('d', 'done')]);
    const log = play(script);
    for (const id of ['r5', 'r15', 'r25', 'r35']) expect(log.some((l) => l.endsWith(`start edit ${id}`))).toBe(true);
    expect(when(log, 'start done d')).toBeLessThanOrEqual(800 + 2400);
  });
  it('thinking does not interrupt an open edit', () => {
    const log = play([[0, start('e', 'edit')], [600, start('t', 'think')], [3000, end('e', 'edit')]]);
    expect(when(log, 'end edit e')).toBe(3000);
    expect(when(log, 'think t')).toBeGreaterThan(3000);
  });
  it('the same id again is an update', () => {
    const q = new AgentQueue();
    q.push(start('e', 'edit'));
    expect(q.next(0)?.kind).toBe('start');
    q.push(start('e', 'edit', { file: 'a' }));
    expect(q.next(10)).toMatchObject({ kind: 'update', step: { file: 'a' } });
    expect(q.next(10)).toBeNull();
    q.push(end('e', 'edit', { added: 3, file: undefined }));
    expect(q.next(2000)).toMatchObject({ kind: 'end', step: { file: 'a', added: 3 } });
  });
  it('comes back to an edit the user allowed, not to one they denied', () => {
    const asked = (ok: boolean) => play([[1, start('e', 'edit')], [5, start('w', 'wait')], [4000, end('w', 'wait', { ok })], [4100, end('e', 'edit', { ok })]]);
    expect(asked(true).filter((l) => l.endsWith('edit e')).map((l) => l.split(' ')[1])).toEqual(['start', 'start', 'end']);
    expect(asked(false).filter((l) => l.endsWith('edit e'))).toHaveLength(1);
  });
  it('a question that is answered already is not shown', () => {
    const log = play([[0, start('a', 'read')], [10, start('w', 'wait')], [20, end('w', 'wait')]]);
    expect(log.some((l) => l.includes('wait'))).toBe(false);
  });
});

describe('two ends in a row', () => {
  it('are both shown, or the edits after them would count to the wrong work', () => {
    const q = new AgentQueue();
    q.push({ id: 'a', phase: 'start', action: 'edit', file: 'a.ts' });
    q.next(0);
    q.push({ id: 'd1', phase: 'end', action: 'done' });
    q.push({ id: 'd2', phase: 'end', action: 'done' });
    expect([q.next(600)?.step.id, q.next(1200)?.step.id]).toEqual(['d1', 'd2']);
  });
});

describe('TrailFeed', () => {
  it('ends the old prompt when another one takes over without a stop', () => {
    const f = new TrailFeed();
    const at = (label: string, ...paths: string[]) => ({ label, running: true, trail: paths.map((path, i) => ({ n: i + 1, path, action: 'edit' as const, lines: 1 })) });
    f.take(at('one', 'a.ts'), false);
    expect(f.take(at('two', 'b.ts'), false).map((s) => s.file ?? s.action)).toEqual(['done', 'b.ts', 'b.ts']);
    expect(f.take(at('two', 'b.ts', 'c.ts'), false).map((s) => s.file ?? s.action)).toEqual(['c.ts', 'c.ts']);
    expect(f.take(at('three'), false).map((s) => s.action)).toEqual(['done']);
    expect(f.take(at('three', 'd.ts'), false).map((s) => s.file ?? s.action)).toEqual(['d.ts', 'd.ts']);
  });

  const s = (n: number) => ({ n, path: `f${n}`, action: 'read' as const, lines: 0 });
  const trail = (k: number) => [...Array(k)].map((_, i) => s(i + 1));
  const starts = (steps: AgentStep[]) => steps.filter((x) => x.phase === 'start').map((x) => x.file);
  it('gives only what is new, and says when it is over', () => {
    const f = new TrailFeed();
    expect(starts(f.take({ label: 'p', running: true, trail: trail(9) }, false))).toEqual(['f9']);
    expect(starts(f.take({ label: 'p', running: true, trail: trail(11) }, false))).toEqual(['f10', 'f11']);
    expect(f.take({ label: 'p', running: false, trail: trail(11) }, false).map((x) => x.action)).toEqual(['done']);
    expect(f.take({ label: 'p', running: false, trail: trail(11) }, false)).toEqual([]);
  });
  it('is silent while the chat leads, and does not repeat that work later', () => {
    const f = new TrailFeed();
    f.take({ label: 'p', running: true, trail: [] }, true);
    expect(f.take({ label: 'p', running: true, trail: trail(5) }, true)).toEqual([]);
    expect(f.take({ label: 'p', running: false, trail: trail(5) }, false)).toEqual([]);
  });
  it('does not act out an old prompt picked in the sidebar', () => {
    const f = new TrailFeed();
    f.take({ label: 'p', running: false, trail: trail(5) }, false);
    expect(f.take({ label: 'old', running: false, trail: trail(3) }, false)).toEqual([]);
  });
});

describe('words', () => {
  it('are plain and short', () => {
    const node = { id: 'x', lane: 'be', kind: 'endpoint', label: '/login', method: 'POST', sub: '', group: '', file: 'a', line: 1 } as const;
    expect(say(start('1', 'read', { file: 'api/a.js' }), { nodes: ['x'] }, { node })).toBe('Reading POST /login');
    expect(say(start('1', 'read', { file: 'api/README.md' }), { nodes: [] }, {})).toBe('Reading README.md');
    expect(say(start('1', 'edit', { file: 'a' }), { nodes: ['x'], item: 1, piece: { kind: 'button', label: 'Cancel' } }, { node })).toBe('Editing button: Cancel');
    expect(say(start('1', 'edit', { file: 'a' }), { nodes: ['x'] }, { node, box: 'Auth' })).toBe('Editing POST /login (in Auth)');
    expect(result(end('1', 'edit', { added: 12, removed: 2 }))).toBe('+12 −2');
    expect(result(end('1', 'run', { ok: false }))).toBe('That did not work');
    expect(result(end('1', 'read'))).toBeNull();
  });
});

describe('cameraFor', () => {
  const view = { w: 1000, h: 600 };
  it('stays when the target is in view, and moves only as far as needed', () => {
    expect(cameraFor({ x: 0, y: 0, z: 1 }, view, { x: 300, y: 200, w: 100, h: 50 }, 0.5)).toBeNull();
    expect(cameraFor({ x: 0, y: 0, z: 1 }, view, { x: 1200, y: 200, w: 100, h: 50 }, 0.5)).toEqual({ x: -370, y: 0, z: 1 });
  });
  it('zooms in on the target, never out', () => {
    const c = cameraFor({ x: 0, y: 0, z: 0.3 }, view, { x: 2000, y: 900, w: 100, h: 200 }, 1.2)!;
    expect(c.z).toBe(1.2);
    expect(2050 * 1.2 + c.x).toBeCloseTo(500);
    expect(cameraFor({ x: 0, y: 0, z: 2 }, view, { x: 200, y: 100, w: 50, h: 50 }, 1.2)).toBeNull();
  });
});
