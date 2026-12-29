// Where does a step of the agent happen on the map? Pure, unit-tested: step + graph in, node ids and,
// for a screen, the piece of it out. A wrong pointer is worse than a vague one: when the change does not
// say clearly which button it is about, the answer is the whole card.
import type { AgentStep } from '../../src/shared/chat';
import type { FlowGraph, WireItem } from '../../src/shared/flow';
import { clean, type Lang } from '../../src/flow/text';
import { extractWire, type WireFact } from '../../src/flow/wire';

export interface AgentTarget {
  /** Nodes the step works on. Several: it cannot be told which of them. Empty: the file is on no card. */
  nodes: string[];
  /** Position in the `wire` of the first node. */
  item?: number;
  /** The piece in words. While it is being added it has no `item` yet: the map does not know it. */
  piece?: { kind: WireItem['kind']; label?: string; adding?: boolean };
  /** The new text of the piece. */
  typed?: string;
}

/** A file used by more nodes than this is shared plumbing: an edit there says nothing about one screen. */
const MAX_OWNERS = 6;

/** Asked for every file of a prompt, again and again: looking through all nodes each time is slow on a big map. */
const indexes = new WeakMap<FlowGraph, { ids: Set<string>; byFile: Map<string, string[]> }>();
function indexOf(graph: FlowGraph) {
  let index = indexes.get(graph);
  if (!index) {
    index = { ids: new Set(graph.nodes.map((n) => n.id)), byFile: new Map() };
    for (const n of graph.nodes) {
      if (n.kind === 'table') continue;
      const list = index.byFile.get(n.file);
      if (list) list.push(n.id);
      else index.byFile.set(n.file, [n.id]);
    }
    indexes.set(graph, index);
  }
  return index;
}

/** Nodes that run a file and exist in this graph. */
function ownersOf(graph: FlowGraph, file: string): string[] {
  const list = graph.owners[file];
  if (!list) return [];
  const { ids } = indexOf(graph);
  return [...new Set(list.map((i) => graph.ownerIds[i]))].filter((id) => ids.has(id));
}

/** The cards a file belongs to. */
export function nodesTouched(graph: FlowGraph, file: string): string[] {
  const own = indexOf(graph).byFile.get(file) ?? [];
  // A route file holds many routes: owners knows which node depends on what, the file itself does not.
  if (own.length === 1) return own;
  const owners = ownersOf(graph, file);
  return owners.length && owners.length <= MAX_OWNERS ? owners : own;
}

/** Routes and screens running a shared file. Too many to color, but an edit there matters most: say it in words. */
export function sharedBy(graph: FlowGraph, file: string): number {
  return nodesTouched(graph, file).length ? 0 : ownersOf(graph, file).length;
}

export function targetOf(graph: FlowGraph, step: AgentStep): AgentTarget {
  if (!step.file) return { nodes: [] };
  const nodes = nodesAt(graph, step.file, step);
  if (step.action !== 'edit' && step.action !== 'wait') return { nodes };
  const lang = langOf(step.file);
  if (!lang) return { nodes };
  // A component may be part of several screens: the first one showing the changed piece will do.
  let vague: AgentTarget = { nodes };
  for (const id of nodes) {
    const wire = graph.nodes.find((n) => n.id === id)?.wire;
    if (!wire?.length) continue;
    const found = findPiece(wire, step.before ?? '', step.after ?? '', lang);
    if (found.item !== undefined) return { ...found, nodes: [id, ...nodes.filter((n) => n !== id)] };
    if (found.piece && !vague.piece) vague = { ...found, nodes };
  }
  return vague;
}

function nodesAt(graph: FlowGraph, file: string, step: AgentStep): string[] {
  const own = graph.nodes.filter((n) => n.file === file && n.kind !== 'table');
  const touched = nodesTouched(graph, file);
  // Tables get no color from a file, but in a schema they are what is being worked on.
  const list = own.length ? own : touched.length ? [] : graph.nodes.filter((n) => n.file === file);
  if (list.length > 1 && step.line) {
    const above = list.filter((n) => n.line <= step.line!).sort((a, b) => b.line - a.line)[0];
    if (above) return [above.id];
  }
  return touched.length ? touched : list.map((n) => n.id);
}

// ---------- which piece of the screen ----------

const LANGS: [RegExp, Lang][] = [[/\.(?:[cm]?[jt]sx?|vue|svelte)$/, 'js'], [/\.dart$/, 'dart'], [/\.swift$/, 'swift'], [/\.kt$/, 'jvm']];
const langOf = (file: string) => LANGS.find(([re]) => re.test(file))?.[1];
/** The reader only looks at files that contain UI. A fragment does not show that, so say it. */
const PREFIX: Partial<Record<Lang, string>> = { dart: 'Widget x;\n', swift: 'some View\n', jvm: '@Composable\n' };

type Found = Omit<AgentTarget, 'nodes'>;

/** The same reader that drew the screen reads the changed fragment, so both use the same words. */
function findPiece(wire: WireItem[], before: string, after: string, lang: Lang): Found {
  const [old, now] = [facts(before, lang), facts(after, lang)];
  const gone = without(old, now);
  const fresh = without(now, old);
  if (gone.length || fresh.length) {
    // The map shows the state before the edit, unless a rescan was faster.
    const was = gone.find((f) => locate(wire, f) !== undefined);
    if (was) {
      const next = gone.length === fresh.length ? fresh[gone.indexOf(was)] : undefined;
      const typed = next && alike(next.kind, was.kind) && next.label !== was.label ? next.label : undefined;
      return { ...pointAt(wire, locate(wire, was)!), typed };
    }
    const is = fresh.find((f) => f.label && locate(wire, f) !== undefined);
    if (is) return pointAt(wire, locate(wire, is)!);
    // New on the screen: nothing to point at yet, but it can be named.
    if (!gone.length) return { piece: { kind: fresh[0].kind, label: fresh[0].label, adding: true } };
    return {};
  }
  const around = old.length ? enclosing(old, before, after) : undefined;
  if (around) {
    const item = locate(wire, around);
    return item === undefined ? {} : pointAt(wire, item);
  }
  // Pieces were read, and the change is in none of them: it is about something else.
  if (old.length || now.length) return {};
  return byText(wire, before, after);
}

const pointAt = (wire: WireItem[], item: number): Found => ({ item, piece: { kind: wire[item].kind, label: wire[item].label } });

function facts(code: string, lang: Lang): WireFact[] {
  const prefix = PREFIX[lang] ?? '';
  // The text comes clipped, so it can end anywhere. That must never stop the cursor.
  try {
    return extractWire(clean(prefix + code, lang), lang).map((f) => ({ ...f, pos: f.pos - prefix.length }));
  } catch {
    return [];
  }
}

const PLAIN = new Set<WireItem['kind']>(['title', 'text']);
/** Whether a text is a title depends on what surrounds it, and a fragment has no surroundings. */
const alike = (a: WireItem['kind'], b: WireItem['kind']) => a === b || (PLAIN.has(a) && PLAIN.has(b));
const same = (a: WireItem, b: WireItem) => alike(a.kind, b.kind) && a.label === b.label;

/** Items of `list` that `other` does not have. */
function without<T extends WireItem>(list: T[], other: WireItem[]): T[] {
  const left = [...other];
  return list.filter((f) => {
    const i = left.findIndex((o) => same(o, f));
    if (i < 0) return true;
    left.splice(i, 1);
    return false;
  });
}

/** Position of a piece on the screen, only when there is exactly one it can be. */
function locate(wire: WireItem[], f: WireItem): number | undefined {
  const hits = wire.flatMap((w, i) => ((f.label ? same(w, f) : alike(w.kind, f.kind)) ? [i] : []));
  return hits.length === 1 ? hits[0] : undefined;
}

/** The piece whose code the change is inside of: a new color on a button leaves its label as it was. */
function enclosing(list: WireFact[], before: string, after: string): WireFact | undefined {
  const [start, end] = changedRange(before, after);
  const f = [...list].reverse().find((x) => x.pos <= start);
  if (!f || list.some((x) => x.pos > start && x.pos < end)) return undefined;
  const between = before.slice(f.pos, start);
  const tag = /^<([\w.-]+)/.exec(between)?.[1];
  // Closed before the change starts: then this is only the neighbour.
  if (tag) {
    const closed = between.includes(`</${tag}`) || between.includes('/>') || (tag === 'input' && /[^=]>/.test(between));
    return closed ? undefined : f;
  }
  let depth = 0;
  for (const ch of between) depth += ch === '(' || ch === '{' ? 1 : ch === ')' || ch === '}' ? -1 : 0;
  return depth > 0 ? f : undefined;
}

/** The part of `before` that differs from `after`. */
function changedRange(before: string, after: string): [number, number] {
  const most = Math.min(before.length, after.length);
  let a = 0;
  while (a < most && before[a] === after[a]) a++;
  let b = 0;
  while (b < most - a && before[before.length - 1 - b] === after[after.length - 1 - b]) b++;
  return [a, before.length - b];
}

/** A fragment too small to read as UI, such as `hintText: 'Email'`: look for the words of the screen in it. */
function byText(wire: WireItem[], before: string, after: string): Found {
  const lines = (s: string, other: string) => {
    const has = new Set(other.split('\n'));
    return s.split('\n').filter((l) => !has.has(l)).join('\n');
  };
  // What differs first, then the rest.
  for (const text of [lines(before, after), lines(after, before), before]) {
    const hits = wire.flatMap((w, i) => (w.label && mentions(text, w.label) ? [i] : []));
    if (hits.length === 1) return pointAt(wire, hits[0]);
    if (hits.length) return {};
  }
  return {};
}

/** The label as a whole string or a whole line, not as a part of other words. */
function mentions(text: string, label: string): boolean {
  if (['"', "'", '`'].some((q) => text.includes(q + label + q))) return true;
  return text.split('\n').some((l) => l.trim() === label);
}

/** Positions in `now` of pieces that are new or changed, compared with the screen before the edit. */
export function freshItems(old: WireItem[] = [], now: WireItem[] = []): number[] {
  const eq = (a: WireItem, b: WireItem) => a.kind === b.kind && a.label === b.label;
  // Longest common part, so that one new button at the top does not make everything below it new.
  const len = Array.from({ length: old.length + 1 }, () => new Array<number>(now.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = now.length - 1; j >= 0; j--) len[i][j] = eq(old[i], now[j]) ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  }
  const out: number[] = [];
  let i = 0;
  for (let j = 0; j < now.length; j++) {
    while (i < old.length && !eq(old[i], now[j]) && len[i + 1][j] >= len[i][j + 1]) i++;
    if (i < old.length && eq(old[i], now[j])) i++;
    else out.push(j);
  }
  return out;
}
