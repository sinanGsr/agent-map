import { describe, expect, it } from 'vitest';
import type { FlowEdge, FlowGraph, FlowNode } from '../src/shared/flow';
import type { MapStep } from '../webview/flow/agentQueue';
import { closeUpOf } from '../webview/flow/closeup';

const node = (id: string, more: Partial<FlowNode> = {}): FlowNode => ({ id, lane: 'fe', kind: 'screen', label: id, sub: '', group: 'g', file: `app/${id}.tsx`, line: 1, ...more });
const route = (id: string, file = `api/${id}.ts`, line = 1) => node(id, { lane: 'be', kind: 'endpoint', file, line });
const table = (id: string) => node(id, { lane: 'db', kind: 'table', file: 'db/1.sql' });
/** "a>b": a uses b. "a~b": a opens b. */
const link = (text: string): FlowEdge => {
  const [from, to] = text.split(/[>~]/);
  return { from, to, kind: text.includes('~') ? 'nav' : 'call', op: 'both', source: 'code', file: '', line: 1 };
};
const graphOf = (nodes: FlowNode[], links: string[], owners: Record<string, string[]> = {}): FlowGraph => ({
  roots: [], nodes, edges: links.map(link), fileCount: 0, ownerIds: nodes.map((n) => n.id),
  owners: Object.fromEntries(Object.entries(owners).map(([f, ids]) => [f, ids.map((id) => nodes.findIndex((n) => n.id === id))])),
});
let count = 0;
const edit = (file: string, more: Partial<MapStep> = {}): MapStep => ({ id: `e${++count}`, phase: 'end', action: 'edit', file, ...more });
const screen = (id: string) => edit(`app/${id}.tsx`);
const alter = (name: string) => edit('db/2.sql', { action: 'create', after: `ALTER TABLE ${name} ADD COLUMN phone text;` });
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

describe('the story of a prompt', () => {
  const nodes = [table('users'), table('logs'), route('getUser'), route('saveUser'), node('Profile'), node('Home'), node('Admin')];
  const graph = graphOf(nodes, ['Profile>getUser', 'getUser>users', 'saveUser>users', 'saveUser>logs', 'Admin>saveUser', 'Home~Profile']);
  const linked = graphOf(nodes, ['Profile>getUser', 'Profile>saveUser', 'getUser>users', 'saveUser>users', 'saveUser>logs', 'Admin>saveUser', 'Home~Profile']);

  it('screen, then the route above it, then the table above that', () => {
    const work = [screen('Profile')];
    expect(closeUpOf(graph, work)).toMatchObject({ changed: ['Profile'], ids: ['users', 'getUser', 'Profile'], more: 0 });
    work.push(edit('api/saveUser.ts'));
    expect(closeUpOf(linked, work)).toMatchObject({ changed: ['Profile', 'saveUser'], ids: ['users', 'logs', 'getUser', 'saveUser', 'Profile', 'Admin'], more: 0 });
    work.push(alter('users'));
    const end = closeUpOf(linked, work)!;
    expect(end.changed).toEqual(['Profile', 'saveUser', 'users']);
    expect([...end.edits]).toEqual([['Profile', work[0]], ['saveUser', work[1]], ['users', work[2]]]);
  });

  it('a call without a route becomes the real route after a rescan', () => {
    const missing = node('miss:PUT /user', { lane: 'be', kind: 'missing', file: '', line: 0 });
    const work = [screen('Profile'), edit('api/saveUser.ts', { action: 'create' })];
    const before = closeUpOf(graphOf([missing, node('Profile')], ['Profile>miss:PUT /user']), work)!;
    expect(before).toMatchObject({ ids: ['miss:PUT /user', 'Profile', 'be:file api/saveUser.ts'], changed: ['Profile', 'be:file api/saveUser.ts'] });
    expect(closeUpOf(linked, work)).toMatchObject({ changed: ['Profile', 'saveUser'] });
    expect(closeUpOf(linked, work)!.ids).not.toContain('miss:PUT /user');
  });

  it('the order is by first edit, the step is the last one', () => {
    const work = [screen('Profile'), screen('Home'), screen('Profile')];
    const up = closeUpOf(linked, work)!;
    expect(up.changed).toEqual(['Profile', 'Home']);
    expect(up.edits.get('Profile')).toBe(work[2]);
  });

  it('only edits that worked', () => {
    expect(closeUpOf(linked, [])).toBeNull();
    expect(closeUpOf(linked, [edit('app/Home.tsx', { action: 'read' }), edit('app/Home.tsx', { ok: false }), edit('', { file: undefined })])).toBeNull();
  });
});

describe('an edit that could be about several nodes', () => {
  const names = ['A', 'B', 'C', 'D'];
  const nodes = [route('list', 'api/all.ts', 1), route('save', 'api/all.ts', 9), route('drop', 'api/all.ts', 20), route('stats', 'api/all.ts', 30), ...names.map((n) => node(n))];
  const graph = graphOf(nodes, ['A>save', 'B>stats', 'A~B'], { 'app/Form.tsx': ['A', 'B'], 'app/Bar.tsx': names });

  it('is about the one linked to the rest of the work, whichever came first', () => {
    expect(closeUpOf(graph, [screen('A'), edit('api/all.ts')])!.changed).toEqual(['A', 'save']);
    expect(closeUpOf(graph, [edit('api/all.ts'), screen('A')])!.changed).toEqual(['save', 'A']);
    expect(closeUpOf(graph, [edit('api/all.ts', { line: 10 }), edit('app/Form.tsx')])!.changed).toEqual(['save', 'A']);
  });
  it('without a hint: all when few, the file itself when many', () => {
    expect(closeUpOf(graph, [edit('app/Form.tsx')])!.changed).toEqual(['A', 'B']);
    expect(closeUpOf(graph, [edit('app/Bar.tsx')])!.changed).toEqual(['be:file app/Bar.tsx']);
    expect(closeUpOf(graph, [screen('C'), edit('api/all.ts')])!.changed).toEqual(['C', 'be:file api/all.ts']);
  });
  it('is certain when it shows the piece', () => {
    const wire = [{ kind: 'button' as const, label: 'Save' }];
    const drawn = { ...graph, nodes: nodes.map((n) => (n.id === 'B' ? { ...n, wire } : n)) };
    expect(closeUpOf(drawn, [edit('app/Form.tsx', { before: '<Button>Save</Button>', after: '<Button>Store</Button>' })])!.changed).toEqual(['B']);
  });
});

describe('what fits', () => {
  it('keeps the newest, then what is linked to it, then the most recent', () => {
    const screens = range(5).map((i) => node(`S${i}`));
    const graph = graphOf([route('r'), ...screens], ['S0>r']);
    const up = closeUpOf(graph, [...range(5).map((i) => screen(`S${i}`)), edit('api/r.ts')])!;
    expect(up.changed).toEqual(['S0', 'S3', 'S4', 'r']);
    // Changed, but no room: not shown as if it were unchanged.
    const all = graphOf([route('r'), ...screens], screens.map((s) => `${s.id}>r`));
    const full = closeUpOf(all, [...range(5).map((i) => screen(`S${i}`)), edit('api/r.ts')])!;
    expect(full).toMatchObject({ ids: ['r', 'S2', 'S3', 'S4'], more: 2 });
  });

  it('four connected nodes in a lane, the bridge between two changes first', () => {
    const routes = range(7).map((i) => route(`r${i}`));
    const graph = graphOf([table('users'), ...routes, node('S')], [...routes.map((r) => `${r.id}>users`), 'S>r6']);
    expect(closeUpOf(graph, [screen('S'), alter('users')])).toMatchObject({ ids: ['users', 'r0', 'r1', 'r2', 'r6', 'S'], more: 3 });
  });

  it('the neighbours of the newest change come first', () => {
    const routes = range(8).map((i) => route(`r${i}`));
    const graph = graphOf([...routes, node('S'), node('T')], routes.map((r, i) => `${i < 4 ? 'S' : 'T'}>${r.id}`));
    expect(closeUpOf(graph, [screen('S'), screen('T')])).toMatchObject({ ids: ['r4', 'r5', 'r6', 'r7', 'S', 'T'], more: 4 });
  });

  it('screens leading to it only when a screen has nothing else', () => {
    const screens = range(5).map((i) => node(`S${i}`));
    const nav = screens.map((s) => `${s.id}~About`);
    expect(closeUpOf(graphOf([node('About'), ...screens], nav), [screen('About')])).toMatchObject({ ids: ['About', 'S0', 'S1'], more: 0 });
    expect(closeUpOf(graphOf([route('r'), node('About'), ...screens], [...nav, 'About>r']), [screen('About')])!.ids).toEqual(['r', 'About']);
  });

  it('stays quick on a big map', () => {
    const [screens, routes, tables] = [range(6000).map((i) => node(`S${i}`)), range(3500).map((i) => route(`r${i}`)), range(500).map((i) => table(`t${i}`))];
    const links = [...range(60000).map((i) => `S${i % 6000}>r${(i * 7) % 3500}`), ...range(20000).map((i) => `r${i % 3500}>t${(i * 3) % 500}`)];
    const graph = graphOf([...tables, ...routes, ...screens], links);
    const work = range(300).map((i) => (i % 3 ? screen(`S${i}`) : alter(`t${i}`)));
    closeUpOf(graph, work);
    const start = performance.now();
    closeUpOf(graph, work);
    // Generous, for slow build machines: looking through all nodes for every edit takes far longer.
    expect(performance.now() - start).toBeLessThan(100);
  });
});

describe('several agents at once', () => {
  const nodes = [table('t'), ...range(6).flatMap((i) => [route(`r${i}`), node(`S${i}`)])];
  const graph = graphOf(nodes, range(6).flatMap((i) => [`S${i}>r${i}`, `r${i}>t`]));
  const by = (agent: string | undefined, id: string) => edit(`app/${id}.tsx`, { agent });

  it('has room for what each of them changes, and for what that is connected to', () => {
    const up = closeUpOf(graph, [by('a', 'S0'), by('b', 'S1'), by('c', 'S2'), by('d', 'S3'), by('a', 'S4')])!;
    expect(up.changed).toEqual(['S0', 'S1', 'S2', 'S3', 'S4']);
    expect(up.ids).toEqual(expect.arrayContaining(['r0', 'r1', 'r2', 'r3', 'r4', 't']));
    expect(closeUpOf(graph, range(5).map((i) => by('a', `S${i}`)))!.changed).toHaveLength(3); // one agent: as before
  });

  it('never drops the last edit of a slower agent', () => {
    const up = closeUpOf(graph, [by('slow', 'S0'), ...range(5).map((i) => by('fast', `S${i + 1}`))])!;
    expect(up.changed).toContain('S0');
    expect(up.changed).toHaveLength(4);
  });
});

describe('a changed file without a card', () => {
  const graph = graphOf([node('A'), node('B'), node('C'), node('D'), node('E'), route('list', 'api/all.ts', 1), route('save', 'api/all.ts', 9)], ['A>list'], { 'app/format.ts': ['A', 'B', 'C', 'D', 'E'] });

  it('is drawn alone when nothing uses it, such as a settings file', () => {
    const up = closeUpOf(graph, [edit('app/ios/Config/Base.xcconfig')])!;
    expect(up).toMatchObject({ ids: ['be:file app/ios/Config/Base.xcconfig'], more: 0, uses: [] });
    expect(up.files[0]).toMatchObject({ kind: 'file', label: 'Base.xcconfig', sub: 'ios/Config' });
  });
  it('also on an empty map', () => {
    expect(closeUpOf(graphOf([], []), [edit('app/index.html', { action: 'create' })])!.ids).toEqual(['be:file app/index.html']);
  });
  it('is linked to what uses it, and says how many more there are', () => {
    const up = closeUpOf(graph, [edit('app/format.ts')])!;
    expect(up.uses.map((e) => e.from)).toEqual(['A', 'B', 'C', 'D']);
    expect(up.more).toBe(1);
  });
  it('has no card of its own once an edit tells which route it is', () => {
    expect(closeUpOf(graph, [edit('api/all.ts', { line: 1 }), edit('api/all.ts', { line: 10 })])!.files).toEqual([]);
  });
  it('leaves nothing behind for the next time', () => {
    closeUpOf(graph, [edit('app/format.ts')]);
    expect(closeUpOf(graph, [screen('B')])!.ids).toEqual(['B']);
  });
  it('the newest one is always there, however many', () => {
    const up = closeUpOf(graph, range(6).map((i) => edit(`app/f${i}.json`)))!;
    expect(up.changed).toEqual(['be:file app/f3.json', 'be:file app/f4.json', 'be:file app/f5.json']);
  });
});
