import { expect, it } from 'vitest';
import type { FlowGraph, FlowNode } from '../src/shared/flow';
import { otherMethod, screensOf, strip } from '../webview/flow/hints';

const node = (id: string, kind: FlowNode['kind'], method?: string, label = id) => ({ id, kind, method, label, lane: kind === 'screen' ? 'fe' : 'be', sub: '', group: '', file: '', line: 1 }) as FlowNode;

it('names a route with the same path and another method, and nothing that is only similar', () => {
  const call = node('c', 'missing', 'DELETE', '/boats/:id');
  const graph = { nodes: [call, node('1', 'endpoint', 'PATCH', '/api/v1/boats/:id'), node('2', 'endpoint', 'GET', '/boats'), node('3', 'endpoint', 'POST', '/admin/boats/:id'), node('4', 'endpoint', 'ANY', '/boats/:id')] } as FlowGraph;
  expect(otherMethod(graph, call).map((n) => n.id)).toEqual(['1']);
  expect(otherMethod(graph, { ...call, method: 'ANY' })).toEqual([]);
});

it('counts the screens a file may affect, through routes too', () => {
  const graph = { nodes: [node('a', 'screen'), node('b', 'screen'), node('r', 'endpoint', 'GET')], edges: [{ from: 'a', to: 'r', kind: 'call' }], owners: { 'x/r.ts': [0], 'x/b.ts': [1] }, ownerIds: ['r', 'b'] } as unknown as FlowGraph;
  expect([screensOf(graph, 'x/r.ts'), screensOf(graph, 'x/b.ts'), screensOf(graph, 'x/none.ts')]).toEqual([1, 1, 0]);
});

it('keeps the edit visible when many steps share a part of the strip', () => {
  expect(strip([])).toEqual([]);
  const many = Array.from({ length: 1000 }, (_, i) => ({ action: i === 500 ? ('edit' as const) : ('read' as const) }));
  expect(strip(many, 100)).toHaveLength(100);
  expect(strip(many, 100).filter((a) => a === 'edit')).toHaveLength(1);
});
