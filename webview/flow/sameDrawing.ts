// Did an edit change anything that is drawn? Most do not: they only move code a few lines down. Then the
// drawing stays, and the (costly) layout is skipped. Pure, unit-tested.
import type { FlowEdge, FlowGraph, FlowNode } from '../../src/shared/flow';

/** Everything about a node except where in its file it is. */
export function sameNode(a: FlowNode, b: FlowNode): boolean {
  return a === b || (
    a.id === b.id && a.lane === b.lane && a.kind === b.kind && a.label === b.label && a.sub === b.sub && a.group === b.group &&
    a.method === b.method && a.file === b.file && a.device === b.device && sameList(a.wire, b.wire) && sameList(a.columns, b.columns));
}

/** Lists of small flat objects: the pieces of a screen, the columns of a table. */
const sameList = (a?: object[], b?: object[]) => a === b || (a?.length === b?.length && JSON.stringify(a) === JSON.stringify(b));

const sameEdge = (a: FlowEdge, b: FlowEdge) => a.from === b.from && a.to === b.to && a.kind === b.kind && a.op === b.op && a.source === b.source;

export function sameDrawing(a: FlowGraph, b: FlowGraph): boolean {
  return a.nodes.length === b.nodes.length && a.edges.length === b.edges.length && a.roots.length === b.roots.length && a.api?.host === b.api?.host && !a.api === !b.api &&
    a.roots.every((r, i) => r.key === b.roots[i].key && r.stack === b.roots[i].stack) &&
    a.edges.every((e, i) => sameEdge(e, b.edges[i])) && a.nodes.every((n, i) => sameNode(n, b.nodes[i]));
}

/** And is it still in the same lines? Those are shown in the details panel, and the agent finds routes by them. */
export function samePlaces(a: FlowGraph, b: FlowGraph): boolean {
  return a.nodes.every((n, i) => n.line === b.nodes[i].line) &&
    a.edges.every((e, i) => e.line === b.edges[i].line && e.file === b.edges[i].file && e.why === b.edges[i].why);
}
