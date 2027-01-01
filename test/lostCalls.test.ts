import { describe, expect, it } from 'vitest';
import { extract, LANG_BY_EXT } from '../src/flow/extract';
import { applyAiLinks, buildGraph } from '../src/flow/link';
import type { FlowGraph } from '../src/shared/flow';
import { CallWatch, lostCalls } from '../src/model/lostCalls';

/** A Next.js page with one call per line, and an Express backend. */
function graphOf(calls: string[], routes: string[], more: Record<string, string> = {}): FlowGraph {
  const files: Record<string, string> = {
    'web/app/boats/page.tsx': `export default function Boats() {\n  useEffect(() => {\n${calls.map(send).join('\n')}\n  });\n  return <p>x</p>;\n}`,
    'server/index.js': `const app = require('express')();\n${routes.map((r) => `app.${r.split(' ')[0].toLowerCase()}('${r.split(' ')[1]}', (req, res) => res.json(1));`).join('\n')}`,
    ...more,
  };
  const facts = new Map(Object.entries(files).map(([key, text]) => [key, extract(text, LANG_BY_EXT[key.split('.').pop()!])]));
  return { ...buildGraph({ files: facts, manifests: new Map() }), roots: [{ key: 'web', stack: 'Next.js' }, { key: 'server', stack: 'Express' }] };
}
const send = (call: string) => {
  const [method, path] = call.split(' ');
  return path ? `    fetch('${path}', { method: '${method}' });` : '';
};
const show = (before: FlowGraph, after: FlowGraph) => lostCalls(before, after).map((l) => `${l.route} > ${l.call}`).sort();
const SCREEN = 'fe:web/app/boats/page.tsx';
const ROUTES = ['GET /api/boats', 'POST /api/boats', 'GET /api/owners'];
const good = graphOf(['GET /boats'], ROUTES);
const typo = graphOf(['GET /boat'], ROUTES);

describe('lostCalls', () => {
  it('reports a renamed route, a removed route and a changed call', () => {
    expect(lostCalls(good, graphOf(['GET /boats'], ['GET /api/ships', 'GET /api/owners']))).toEqual([
      { from: SCREEN, to: 'miss:GET /boats', route: 'GET /api/boats', call: 'GET /boats', file: 'web/app/boats/page.tsx', line: 3 },
    ]);
    expect(show(good, graphOf(['GET /boats'], ['GET /api/owners']))).toEqual(['GET /api/boats > GET /boats']);
    expect(show(good, typo)).toEqual(['GET /api/boats > GET /boat']);
    // The path is the same, only no route takes this method any more.
    expect(show(good, graphOf(['DELETE /boats'], ROUTES))).toEqual(['GET /api/boats > DELETE /boats']);
  });

  it('says nothing when all is well, or the call was deleted, moved or fixed', () => {
    expect(show(good, good)).toEqual([]);
    expect(show(good, graphOf([], ROUTES))).toEqual([]);
    expect(show(good, graphOf(['', '', 'GET /boats'], ROUTES))).toEqual([]);
    expect(show(good, graphOf(['GET /owners'], ROUTES))).toEqual([]);
    expect(show(typo, good)).toEqual([]);
    expect(show(good, graphOf(['GET https://maps.example.org/boats'], ROUTES))).toEqual([]);
  });

  it('does not count what was missing before, nor a new call', () => {
    expect(show(typo, typo)).toEqual([]);
    expect(show(typo, graphOf(['GET /baot'], ROUTES))).toEqual([]);
    expect(show(good, graphOf(['GET /boats', 'GET /weather'], ROUTES))).toEqual([]);
    // One deleted and one new call: another path and another method, so not the same call.
    expect(show(good, graphOf(['POST /weather'], ROUTES))).toEqual([]);
  });

  it('pairs by path first, then by the closest line, and uses every call once', () => {
    const before = graphOf(['GET /boats', 'GET /owners'], ROUTES);
    expect(show(before, graphOf(['GET /owners', 'GET /boats'], ['POST /api/x']))).toEqual(['GET /api/boats > GET /boats', 'GET /api/owners > GET /owners']);
    expect(show(before, graphOf(['GET /boat', 'GET /owner'], ROUTES))).toEqual(['GET /api/boats > GET /boat', 'GET /api/owners > GET /owner']);
    expect(show(before, graphOf(['', 'GET /owner'], ROUTES))).toEqual(['GET /api/owners > GET /owner']);
    expect(show(graphOf(['GET /boats', 'POST /boats'], ROUTES), graphOf(['POST /boats', 'GET /boats'], ['GET /api/owners']))).toEqual(['GET /api/boats > GET /boats', 'POST /api/boats > POST /boats']);
    // The call that was missing already takes its own new text, not the deleted call next to it.
    expect(show(graphOf(['GET /boats', 'GET /typo'], ROUTES), graphOf(['', 'GET /typos'], ROUTES))).toEqual([]);
  });

  it('does not warn when two routes fit equally well: the call still matches', () => {
    const after = graphOf(['GET /boats'], ['GET /v1/boats', 'GET /v2/boats']);
    expect(after.nodes.some((n) => n.kind === 'missing')).toBe(true);
    expect(show(good, after)).toEqual([]);
  });

  it('leaves out links of the AI', () => {
    const linked = applyAiLinks(typo, [{ from: 'miss:GET /boat', to: good.nodes.find((n) => n.label === '/api/boats' && n.method === 'GET')!.id, why: 'same thing' }]);
    expect(linked.edges.some((e) => e.source === 'ai')).toBe(true);
    expect(show(linked, graphOf(['GET /boat'], ['GET /api/owners']))).toEqual([]);
    expect(show(good, linked)).toEqual([]);
  });

  it('does not compare what is not whole', () => {
    expect(show({ ...good, limit: 9 }, typo)).toEqual([]);
    expect(show(good, { ...typo, limit: 9 })).toEqual([]);
    expect(show(good, { ...typo, api: {} })).toEqual([]);
    expect(show(good, { ...typo, roots: typo.roots.slice(1) })).toEqual([]);
    expect(show(good, { ...typo, roots: [...typo.roots].reverse() })).toHaveLength(1);
    expect(show(good, { ...typo, nodes: typo.nodes.filter((n) => n.kind !== 'endpoint') })).toEqual([]);
  });
});

describe('CallWatch', () => {
  const calls = (w: CallWatch) => w.lost().map((l) => `${l.route} > ${l.call}`).sort();
  /** Claude works, and these graphs arrive meanwhile. */
  const work = (w: CallWatch, ...graphs: FlowGraph[]) => {
    w.working(true);
    for (const g of graphs) w.graph(g);
    w.working(false);
  };
  const LOST = ['GET /api/boats > GET /boat'];

  it('is quiet before and during the work, and warns after it', () => {
    const w = new CallWatch();
    expect(calls(w)).toEqual([]);
    w.graph(good);
    w.graph(typo);
    expect(calls(w)).toEqual([]); // nobody has worked yet
    w.graph(good);
    w.working(true);
    w.graph(typo);
    w.working(true); // said again: still the same work
    expect(calls(w)).toEqual([]);
    w.working(false);
    w.working(false);
    expect(calls(w)).toEqual(LOST);
  });

  it('follows a graph that arrives after the work, and forgets a call that matches again', () => {
    const w = new CallWatch();
    w.graph(good);
    work(w);
    expect(calls(w)).toEqual([]);
    w.graph(typo);
    expect(calls(w)).toEqual(LOST);
    w.graph(good);
    expect(calls(w)).toEqual([]);
  });

  it('takes the first graph as the start when the map is opened during the work', () => {
    const w = new CallWatch();
    w.working(true);
    w.graph(good);
    w.graph(typo);
    w.working(false);
    expect(calls(w)).toEqual(LOST);
  });

  it('keeps an open warning through more work, next to a new one, until it is fixed', () => {
    const w = new CallWatch();
    w.graph(graphOf(['GET /boats', 'GET /owners'], ROUTES));
    work(w, graphOf(['GET /boat', 'GET /owners'], ROUTES));
    work(w);
    expect(calls(w)).toEqual(LOST);
    work(w, graphOf(['GET /bat', 'GET /owner'], ROUTES)); // wrong in another way, and one more
    expect(calls(w)).toEqual(['GET /api/boats > GET /bat', 'GET /api/owners > GET /owner']);
    work(w, graphOf(['GET /boats', 'GET /owner'], ROUTES));
    expect(calls(w)).toEqual(['GET /api/owners > GET /owner']);
  });

  it('keeps an open warning when its route is gone from the code', () => {
    const w = new CallWatch();
    const without = graphOf(['GET /boats'], ['GET /api/owners']);
    w.graph(good);
    work(w, without);
    work(w, without);
    expect(calls(w)).toEqual(['GET /api/boats > GET /boats']);
  });

  it('does not repeat what was dismissed, but reports other calls and new work', () => {
    const w = new CallWatch();
    w.graph(graphOf(['GET /boats', 'GET /owners'], ROUTES));
    work(w, graphOf(['GET /boat', 'GET /owners'], ROUTES));
    w.dismiss();
    expect(calls(w)).toEqual([]);
    w.graph(graphOf(['GET /bo', 'GET /owners'], ROUTES));
    expect(calls(w)).toEqual([]);
    w.graph(graphOf(['GET /bo', 'GET /owner'], ROUTES)); // the last scan came late
    expect(calls(w)).toEqual(['GET /api/owners > GET /owner']);
    w.dismiss();
    w.graph(graphOf(['GET /boats', 'GET /owners'], ROUTES));
    work(w, graphOf(['GET /boat', 'GET /owners'], ROUTES));
    expect(calls(w)).toEqual(LOST);
  });

  it('does not take a route the user hid for a lost one, and keeps the warnings there are', () => {
    const all = graphOf(['GET /boats', 'GET /owners'], ROUTES);
    const ownersHidden = graphOf(['GET /boats', 'GET /owners'], ROUTES.slice(0, 2));
    const w = new CallWatch();
    w.graph(all);
    work(w);
    w.graph(ownersHidden, 'server/owners.js');
    expect(calls(w)).toEqual([]);
    w.graph(all);
    expect(calls(w)).toEqual([]);
    work(w, graphOf(['GET /boat', 'GET /owners'], ROUTES));
    w.graph(graphOf(['GET /boat', 'GET /owners'], ROUTES.slice(0, 2)), 'server/owners.js');
    expect(calls(w)).toEqual(LOST);
    w.working(true);
    w.graph(graphOf(['GET /boat', 'GET /owners'], ROUTES));
    w.graph(ownersHidden, 'server/owners.js');
    w.working(false);
    expect(calls(w)).toEqual([]);
  });

  it('ignores a dismiss while Claude works: there was nothing to close', () => {
    const w = new CallWatch();
    w.graph(good);
    w.working(true);
    w.graph(typo);
    w.dismiss();
    w.working(false);
    expect(calls(w)).toEqual(LOST);
  });
});
