import { describe, expect, it } from 'vitest';
import type { FlowGraph } from '../src/shared/flow';
import { sameDrawing, samePlaces } from '../webview/flow/sameDrawing';

const graph = (): FlowGraph => ({
  roots: [{ key: 'app', stack: 'React' }],
  nodes: [
    { id: 'fe:a', lane: 'fe', kind: 'screen', label: 'A', sub: '/a', group: 'G', file: 'app/a.tsx', line: 1, wire: [{ kind: 'button', label: 'Save' }] },
    { id: 'db:t', lane: 'db', kind: 'table', label: 't', sub: 'SQL', group: 'G', file: 'app/t.sql', line: 1, columns: [{ name: 'id' }] },
  ],
  edges: [{ from: 'fe:a', to: 'db:t', kind: 'data', op: 'read', source: 'code', file: 'app/a.tsx', line: 4 }],
  owners: {}, ownerIds: [], fileCount: 2,
});

describe('sameDrawing', () => {
  it('ignores code that only moved, but notices that it moved', () => {
    const next = graph();
    next.nodes[0].line = 9;
    expect(sameDrawing(graph(), next)).toBe(true);
    expect(samePlaces(graph(), next)).toBe(false);
    expect(samePlaces(graph(), graph())).toBe(true);
  });

  it.each<[string, (g: FlowGraph) => void]>([
    ['a label', (g) => (g.nodes[0].label = 'B')],
    ['a button on a screen', (g) => (g.nodes[0].wire![0].label = 'Send')],
    ['a column', (g) => g.nodes[1].columns!.push({ name: 'x' })],
    ['a new node', (g) => g.nodes.push({ ...g.nodes[0], id: 'fe:b' })],
    ['the direction of a link', (g) => (g.edges[0].op = 'write')],
    ['a removed link', (g) => g.edges.pop()],
    ['a stack', (g) => (g.roots[0].stack = 'Vue')],
  ])('sees a change of %s', (_, change) => {
    const next = graph();
    change(next);
    expect(sameDrawing(graph(), next)).toBe(false);
  });
});
