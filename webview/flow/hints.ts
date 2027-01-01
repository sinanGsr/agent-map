// Small facts next to things that are already on the map. Pure, unit-tested.
import { parseUrl } from '../../src/flow/paths';
import type { FlowGraph, FlowNode } from '../../src/shared/flow';
import type { TrailStep } from '../../src/shared/messages';
import { impactOf, nodesOfFile } from './impact';

/** Without what a base address often hides: /api/v1. Every parameter is the same. */
const pathOf = (n: FlowNode) => parseUrl(n.label).segments.join('/').toLowerCase().replace(/^(?:api\/)?(?:v\d+\/)?/, '').replace(/(^|\/):[^/]+/g, '$1*');

/** Routes with exactly the path of a call that found none, but for another method. */
export function otherMethod(graph: FlowGraph, call: FlowNode): FlowNode[] {
  if (call.kind !== 'missing' || !call.method || /^(ANY|CALL)$/.test(call.method)) return [];
  const path = pathOf(call);
  return graph.nodes.filter((n) => n.kind === 'endpoint' && n.method !== 'ANY' && n.method !== 'CALL' && n.method !== call.method && pathOf(n) === path);
}

const reaches = new WeakMap<FlowGraph, Map<string, number>>();
/** Screens that a change of this file may affect. 0 means: none found, not: none. */
export function screensOf(graph: FlowGraph, file: string): number {
  let known = reaches.get(graph);
  if (!known) reaches.set(graph, (known = new Map()));
  let n = known.get(file);
  if (n === undefined) {
    const { source, via } = impactOf(graph, nodesOfFile(graph, file));
    n = graph.nodes.filter((x) => x.lane === 'fe' && (source.has(x.id) || via.has(x.id))).length;
    known.set(file, n);
  }
  return n;
}

const RANK = { read: 0, edit: 1, create: 2, delete: 3 } as const;
/** The replay as a strip of at most `most` parts: in each the step that matters most. */
export function strip(steps: Pick<TrailStep, 'action'>[], most = 120): TrailStep['action'][] {
  const parts = Math.min(most, steps.length);
  return Array.from({ length: parts }, (_, i) =>
    steps.slice(Math.floor((i * steps.length) / parts), Math.floor(((i + 1) * steps.length) / parts)).map((s) => s.action).reduce((a, b) => (RANK[b] > RANK[a] ? b : a)));
}
