import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Checklist, filesBehind } from '../src/checklist';
import type { FlowEdge, FlowGraph, FlowNode, NodeKind } from '../src/shared/flow';

const node = (id: string, kind: NodeKind, file = ''): FlowNode => ({ id, kind, file, lane: kind === 'screen' ? 'fe' : kind === 'table' ? 'db' : 'be', label: id, sub: '', group: '', line: 1 });
const edge = (from: string, to: string, kind: FlowEdge['kind']): FlowEdge => ({ from, to, kind, op: 'read', source: 'code', file: '', line: 1 });

/** Home -> GET /trips -> trips, and Home opens Login. api.ts is shared by both screens. */
function graphOf(extra: Record<string, number[]> = {}): FlowGraph {
  return {
    roots: [], fileCount: 0, ownerIds: ['home', 'login', 'route', 'trips'],
    nodes: [node('home', 'screen', 'app/home.ts'), node('login', 'screen', 'app/login.ts'), node('route', 'endpoint', 'app/route.ts'), node('trips', 'table', 'app/schema.sql'), node('gone', 'missing')],
    edges: [edge('home', 'route', 'call'), edge('home', 'gone', 'call'), edge('route', 'trips', 'data'), edge('home', 'login', 'nav')],
    owners: { 'app/home.ts': [0], 'app/login.ts': [1], 'app/api.ts': [0, 1], 'app/route.ts': [2], 'app/db.ts': [2], ...extra },
  };
}

describe('filesBehind', () => {
  it('follows calls and data, but not the way to another screen', () => {
    expect(filesBehind(graphOf(), 'home')).toEqual(['app/api.ts', 'app/db.ts', 'app/home.ts', 'app/route.ts', 'app/schema.sql']);
    expect(filesBehind(graphOf(), 'login')).toEqual(['app/api.ts', 'app/login.ts']);
    expect(filesBehind(graphOf(), 'nobody')).toEqual([]);
  });

  it('ends when links go round in a circle', () => {
    const graph = graphOf();
    graph.edges.push(edge('trips', 'route', 'data'));
    expect(filesBehind(graph, 'route')).toEqual(['app/db.ts', 'app/route.ts', 'app/schema.sql']);
  });
});

describe('Checklist, with real files', () => {
  let dir = '';
  let graph: FlowGraph | undefined;
  let stored: Record<string, string>;
  let saves = 0;
  let told: string[][];
  let graphAsked = 0;
  const write = (name: string, text: string) => writeFileSync(path.join(dir, name), text);
  const open = () => new Checklist({
    graph: () => (graphAsked++, graph),
    locate: (key) => path.join(dir, key.slice('app/'.length)),
    load: () => stored,
    save: (t) => void (saves++, (stored = t)),
    changed: (ids) => void told.push(ids),
  });
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'agent-map-'));
    for (const f of ['home.ts', 'login.ts', 'api.ts', 'route.ts', 'db.ts', 'schema.sql', 'other.ts']) write(f, 'one');
    graph = graphOf();
    stored = {};
    saves = graphAsked = 0;
    told = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const both = async () => {
    const list = open();
    await Promise.all([list.set('login', true), list.set('home', true)]);
    expect(list.ids()).toEqual(['home', 'login']);
    return list;
  };

  it('keeps a tick when something else changes', async () => {
    const list = await both();
    write('other.ts', 'two');
    await list.check();
    expect(list.ids()).toEqual(['home', 'login']);
    expect(saves).toBe(2);
    expect(told).toEqual([['login'], ['home', 'login']]);
  });

  it('clears all screens that share a changed file', async () => {
    const list = await both();
    write('api.ts', 'two');
    await list.check();
    expect(list.ids()).toEqual([]);
    expect(stored).toEqual({});
    expect(told.at(-1)).toEqual([]);
  });

  it.each(['route.ts', 'db.ts', 'schema.sql'])('clears only the screen in front of a changed %s', async (file) => {
    const list = await both();
    write(file, 'two');
    await list.check();
    expect(list.ids()).toEqual(['login']);
  });

  it('clears when a file is deleted, or a new one joins', async () => {
    const list = await both();
    rmSync(path.join(dir, 'route.ts'));
    await list.check();
    expect(list.ids()).toEqual(['login']);
    graph = graphOf({ 'app/other.ts': [1] });
    await list.check();
    expect(list.ids()).toEqual([]);
  });

  it('notices a change made while the editor was closed', async () => {
    await both();
    write('home.ts', 'two');
    const list = open();
    expect(list.ids()).toEqual(['home', 'login']);
    await list.check();
    expect(list.ids()).toEqual(['login']);
  });

  it('keeps a tick when a file is changed and changed back', async () => {
    const list = await both();
    write('api.ts', 'two');
    write('api.ts', 'one');
    await list.check();
    expect(list.ids()).toEqual(['home', 'login']);
    expect(saves).toBe(2);
  });

  it('waits for a graph with screens, then drops screens that are gone', async () => {
    const list = await both();
    graph = undefined;
    await list.check();
    graph = { ...graphOf(), nodes: [] };
    await list.check();
    expect(list.ids()).toEqual(['home', 'login']);
    graph = graphOf();
    graph.nodes = graph.nodes.filter((n) => n.id !== 'login');
    await list.check();
    expect(list.ids()).toEqual(['home']);
  });

  it('ignores a tick on a screen it does not know', async () => {
    const list = open();
    await list.set('nobody', true);
    graph = undefined;
    await list.set('home', true);
    expect([list.ids(), saves, told]).toEqual([[], 0, []]);
  });

  it('does nothing without a tick, and saves only what is new', async () => {
    const list = open();
    await list.check();
    expect(graphAsked).toBe(0);
    await list.set('home', false);
    expect(saves).toBe(0);
    await list.set('home', true);
    await list.set('home', true);
    expect([saves, told.length]).toEqual([1, 1]);
    list.tell();
    expect(told).toEqual([['home'], ['home']]);
  });

  it('runs one after the other, and puts waiting checks together', async () => {
    const list = await both();
    graphAsked = 0;
    const first = list.check();
    await Promise.resolve(); // it runs now
    const second = list.check();
    expect(list.check()).toBe(second);
    await Promise.all([first, second]);
    expect(graphAsked).toBe(2);
    await Promise.all([list.set('home', false), list.check(), list.set('home', true), list.set('login', false), list.check()]);
    expect(list.ids()).toEqual(['home']);
  });

  it('does not take a change made right after the click for tested', async () => {
    const list = await both();
    const checks = [list.check(), list.set('home', true)];
    const clicked = Date.now();
    while (Date.now() < clicked + 5); // the tick has not read anything yet
    write('home.ts', 'two');
    // Not put together with the check before the tick, which would be too early.
    await Promise.all([...checks, list.check()]);
    expect(list.ids()).toEqual(['login']);
  });
});
