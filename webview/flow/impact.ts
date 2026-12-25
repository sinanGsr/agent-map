// "What breaks if I change this?" Follows the links backwards: from a table to the routes using it, and on
// to the screens calling those. Pure, unit-tested. The answer is "may be affected", never "will break".
import type { FlowGraph, FlowNode } from '../../src/shared/flow';

export interface Impact {
  /** What is being changed. */
  source: Set<string>;
  /** Uses it itself. */
  direct: Set<string>;
  /** Uses something that uses it. */
  indirect: Set<string>;
  /** Affected node -> the node it is affected through. */
  via: Map<string, string>;
  /** Screens that open an affected screen. Not affected themselves, but good to test. */
  entry: Set<string>;
}

export function impactOf(graph: FlowGraph, sources: string[]): Impact {
  const users = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (e.kind === 'nav') continue;
    const list = users.get(e.to);
    if (list) list.push(e.from);
    else users.set(e.to, [e.from]);
  }
  const out: Impact = { source: new Set(sources), direct: new Set(), indirect: new Set(), via: new Map(), entry: new Set() };
  // Breadth first, so everything is reached by its shortest way.
  let ring = [...out.source];
  for (let depth = 0; ring.length; depth++) {
    const next: string[] = [];
    for (const id of ring) {
      for (const user of users.get(id) ?? []) {
        if (out.source.has(user) || out.via.has(user)) continue;
        out.via.set(user, id);
        (depth === 0 ? out.direct : out.indirect).add(user);
        next.push(user);
      }
    }
    ring = next;
  }
  const hit = (id: string) => out.source.has(id) || out.via.has(id);
  for (const e of graph.edges) if (e.kind === 'nav' && hit(e.to) && !hit(e.from)) out.entry.add(e.from);
  return out;
}

/** Nodes that run code from a file. A schema file has none: there it is the tables it declares. */
export function nodesOfFile(graph: FlowGraph, file: string): string[] {
  const schema = /\.(sql|prisma)$/.test(file) ? graph.nodes.filter((n) => n.kind === 'table' && n.file === file).map((n) => n.id) : [];
  const ids = (graph.owners[file] ?? []).map((i) => graph.ownerIds[i]);
  const known = new Set(graph.nodes.map((n) => n.id));
  return [...new Set([...schema, ...ids])].filter((id) => known.has(id));
}

/** Affected nodes, screens first: they are what a user of the app notices. */
export function affected(graph: FlowGraph, impact: Impact): FlowNode[] {
  const rank = { fe: 0, be: 1, db: 2 };
  return graph.nodes
    .filter((n) => impact.via.has(n.id))
    .sort((a, b) => rank[a.lane] - rank[b.lane] || Number(impact.indirect.has(a.id)) - Number(impact.indirect.has(b.id)) || a.label.localeCompare(b.label));
}
