// Finding cards by what one sees: the name first, then what is written on a screen, the columns of a table,
// and the file. Pure, unit-tested.
import type { FlowNode } from '../../src/shared/flow';

export interface Found {
  node: FlowNode;
  /** Why it was found, when its name does not say so: `button "Cancel booking"`. */
  by?: string;
}

/** One or two letters are in every second button. */
const MIN_INSIDE = 3;
const WORD: Partial<Record<NonNullable<FlowNode['wire']>[number]['kind'], string>> = { input: 'field', button: 'button', title: 'title', tabs: 'tab', toggle: 'switch' };

export function search(nodes: FlowNode[], text: string, most = 12): Found[] {
  const q = text.trim().toLowerCase();
  if (!q) return [];
  const named = nodes
    .map((node) => ({ node, at: `${node.label} ${node.sub} ${node.group}`.toLowerCase().indexOf(q) }))
    .filter((r) => r.at >= 0)
    .sort((a, b) => a.at - b.at || a.node.label.length - b.node.label.length)
    .slice(0, most)
    .map(({ node }): Found => ({ node }));
  if (q.length < MIN_INSIDE || named.length === most) return named;

  const have = new Set(named.map((f) => f.node));
  const inside: Found[] = [];
  for (const node of nodes) {
    if (named.length + inside.length >= most) break;
    const by = have.has(node) ? undefined : insideOf(node, q);
    if (by) inside.push({ node, by });
  }
  return [...named, ...inside];
}

/** The first thing on the card that fits. */
function insideOf(n: FlowNode, q: string): string | undefined {
  const item = n.wire?.find((w) => w.label?.toLowerCase().includes(q));
  if (item) return `${WORD[item.kind] ?? 'text'} "${item.label}"`;
  const column = n.columns?.find((c) => c.name.toLowerCase().includes(q));
  if (column) return `column ${column.name}`;
  const file = n.file.split('/').pop()!;
  return file.toLowerCase().includes(q) ? file : undefined;
}
