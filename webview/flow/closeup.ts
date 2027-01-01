// The close-up: while Claude changes code, the map shows only what is being changed and what that is
// connected to, large. This decides which cards those are. Pure, unit-tested: edits + graph in, node ids out.
import type { FlowEdge, FlowGraph, FlowNode, Lane } from '../../src/shared/flow';
import type { MapStep } from './agentQueue';
import { targetOf } from './agentTarget';

export interface CloseUp {
  /** Every node to draw: `changed` and what it is connected to. In the order of the graph. */
  ids: string[];
  /** Nodes being changed, oldest first. */
  changed: string[];
  /** Changed node -> the last edit of it. */
  edits: Map<string, MapStep>;
  /** Connected nodes that were left out, to keep it readable. */
  more: number;
  /** Cards that only exist here: changed files the map has no card for, or too many. Their ids are in `ids` too. */
  files: FlowNode[];
  /** What is drawn of them: a route or screen -> the file it runs code from. */
  uses: FlowEdge[];
}

/** Per lane. More cards than this and they are too small to read. */
const MAX_CHANGED = 3;
/** With several agents at work each needs room: one more card per agent, up to this. */
const MOST_CHANGED = 8;
const MAX_CONNECTED = 4;
/** Next to a changed card. Its neighbours are there to show what it is part of, not to be read one by one. */
const MAX_BESIDE = 2;
/** An edit that could be about more nodes than this says nothing about any of them. */
const MAX_UNSURE = 3;

/** `work`: the edits of this prompt, oldest first, one entry per step id. null: nothing was changed. */
export function closeUpOf(graph: FlowGraph, work: MapStep[]): CloseUp | null {
  const { links, files, story } = withFiles(graph, linksOf(graph), work.filter((s) => (s.action === 'edit' || s.action === 'create') && s.ok !== false && !!s.file));
  const newest = story[story.length - 1];
  if (!newest) return null;

  const all = new Map<string, Changed>();
  story.forEach(({ step, nodes }, at) => {
    for (const id of nodes) all.set(id, { first: all.get(id)?.first ?? at, last: at, step });
  });
  // What each agent did last is what the user sees happening now.
  const latest = new Map(story.map(({ step, nodes }) => [step.agent, nodes]));
  const current = [...new Set([...newest.nodes, ...[...latest.values()].flat()])];
  const extra = latest.size - 1;
  const kept = keepChanged(links, all, current, Math.min(MOST_CHANGED, MAX_CHANGED + extra));
  const { connected, more } = connect(links, all, kept, current, Math.min(2, extra));
  const drawn = new Set([...kept, ...connected]);
  const changed = [...kept].sort((a, b) => all.get(a)!.first - all.get(b)!.first);
  const shown = files.filter((n) => drawn.has(n.id));
  return {
    ids: [...graph.nodes, ...shown].filter((n) => drawn.has(n.id)).map((n) => n.id),
    changed,
    edits: new Map(changed.map((id) => [id, all.get(id)!.step])),
    more,
    files: shown,
    uses: shown.flatMap((n) => [...nearOf(links, n.id)].filter((id) => drawn.has(id)).map((from): FlowEdge => ({ from, to: n.id, kind: 'call', op: 'read', source: 'code', file: '', line: 0, why: 'uses this file' }))),
  };
}

/** `first` and `last`: positions of its edits in the story. */
interface Changed {
  first: number;
  last: number;
  step: MapStep;
}

// ---------- the links of the graph ----------

interface Links {
  lane: Map<string, Lane>;
  /** Both directions, without navigation. */
  near: Map<string, Set<string>>;
  /** Screen -> the screens that open it. */
  entries: Map<string, Set<string>>;
  /** File -> the nodes written in it. */
  inFile: Map<string, string[]>;
}

/** Asked again at every step, while the graph changes only with a scan. */
const known = new WeakMap<FlowGraph, Links>();
function linksOf(graph: FlowGraph): Links {
  let links = known.get(graph);
  if (links) return links;
  links = { lane: new Map(graph.nodes.map((n) => [n.id, n.lane])), near: new Map(), entries: new Map(), inFile: new Map() };
  for (const n of graph.nodes) {
    const list = links.inFile.get(n.file);
    if (list) list.push(n.id);
    else links.inFile.set(n.file, [n.id]);
  }
  const add = (map: Map<string, Set<string>>, id: string, other: string) => {
    const set = map.get(id);
    if (set) set.add(other);
    else map.set(id, new Set([other]));
  };
  for (const e of graph.edges) {
    if (e.from === e.to || !links.lane.has(e.from) || !links.lane.has(e.to)) continue;
    if (e.kind === 'nav') add(links.entries, e.to, e.from);
    else {
      add(links.near, e.from, e.to);
      add(links.near, e.to, e.from);
    }
  }
  known.set(graph, links);
  return links;
}

const nearOf = (links: Links, id: string): Iterable<string> => links.near.get(id) ?? [];

// ---------- which nodes the edits are about ----------

interface Resolved {
  step: MapStep;
  nodes: string[];
}

interface Answer {
  nodes: string[];
  certain: boolean;
  /** The routes and screens written in its file at that time. */
  inFile: string;
  graph: FlowGraph;
}
/** Reading the changed fragments is the slow part, and only the newest edit is new. */
const answers = new WeakMap<MapStep, Answer>();
function answerFor(graph: FlowGraph, links: Links, step: MapStep): Answer {
  const old = answers.get(step);
  if (old?.graph === graph) return old;
  const inFile = (links.inFile.get(step.file ?? '') ?? []).join('\n');
  let answer: Answer;
  if (old && old.nodes.length === 1 && old.inFile === inFile && links.lane.has(old.nodes[0])) {
    // Later edits move the lines of a file, so an old line may now be that of the route above.
    answer = { ...old, graph };
  } else {
    const target = targetOf(graph, step);
    // It points at a piece of the screen, so that screen it is.
    answer = { nodes: target.item === undefined ? target.nodes : target.nodes.slice(0, 1), certain: !!target.certain, inFile, graph };
  }
  answers.set(step, answer);
  return answer;
}

/** Edits that are on no card, or could be on too many, have no nodes. */
function resolve(graph: FlowGraph, links: Links, edits: MapStep[]): Resolved[] {
  const found = edits.map((step) => {
    const { nodes, certain } = answerFor(graph, links, step);
    return { step, nodes, certain: certain || nodes.length === 1 };
  });
  // What is certain and what is linked to that: the other edits are most likely about the same work.
  const likely = new Set<string>();
  const believe = (ids: string[]) => {
    for (const id of ids) {
      likely.add(id);
      for (const other of nearOf(links, id)) likely.add(other);
    }
  };
  for (const { nodes, certain } of found) if (certain) believe(nodes);
  for (const f of found) {
    if (f.certain || !f.nodes.length) continue;
    const some = f.nodes.filter((id) => likely.has(id));
    if (some.length) f.nodes = some;
    if (f.nodes.length > MAX_UNSURE) f.nodes = [];
    believe(f.nodes);
  }
  return found;
}

// ---------- files without a card ----------

const fileId = (file: string) => `be:file ${file}`;

/**
 * A settings file, a test, or a helper that half of the app uses: no card stands for it, but it is what Claude
 * is changing, so it gets one of its own. Not when another edit told which card the file belongs to.
 */
function withFiles(graph: FlowGraph, known: Links, edits: MapStep[]): { links: Links; files: FlowNode[]; story: Resolved[] } {
  const found = resolve(graph, known, edits);
  const placed = new Set(found.filter((f) => f.nodes.length).map((f) => f.step.file!));
  const lost = [...new Set(found.map((f) => f.step.file!))].filter((file) => !placed.has(file));
  // `known` is kept for the next time: what is added here must not stay in it.
  const links = lost.length ? { ...known, lane: new Map(known.lane), near: new Map(known.near) } : known;
  const files = lost.map((file): FlowNode => {
    const id = fileId(file);
    const path = file.split('/');
    const users = [...(known.inFile.get(file) ?? []), ...(graph.owners[file] ?? []).map((i) => graph.ownerIds[i])].filter((n) => known.lane.has(n));
    links.lane.set(id, 'be');
    links.near.set(id, new Set(users));
    for (const n of users) links.near.set(n, new Set([...nearOf(links, n), id]));
    return { id, lane: 'be', kind: 'file', label: path.at(-1)!, sub: path.slice(1, -1).join('/'), group: path.slice(-3, -1).join('/'), file, line: 1 };
  });
  const own = new Set(lost);
  const story = found.map((f) => (own.has(f.step.file!) ? { ...f, nodes: [fileId(f.step.file!)] } : f)).filter((f) => f.nodes.length);
  return { links, files, story };
}

// ---------- what fits ----------

/** The newest edit (of each agent) always stays, then what belongs to it, then the most recent. */
function keepChanged(links: Links, all: Map<string, Changed>, newest: string[], most: number): Set<string> {
  const together = new Set(newest);
  // A set also visits what is added on the way, so this walks from one changed node to the next.
  for (const id of together) for (const other of nearOf(links, id)) if (all.has(other)) together.add(other);
  const rank = (id: string) => (newest.includes(id) ? 0 : together.has(id) ? 1 : 2);
  const order = [...all.keys()].sort((a, b) => rank(a) - rank(b) || all.get(b)!.last - all.get(a)!.last);
  return new Set(order.filter(room(links, () => most)));
}

/** The unchanged nodes around the changed ones. */
function connect(links: Links, all: Map<string, Changed>, kept: Set<string>, newest: string[], spare: number): { connected: Set<string>; more: number } {
  const recent = [...kept].sort((a, b) => all.get(b)!.last - all.get(a)!.last);
  // Neighbour -> how many changed nodes it touches: a route between a changed screen and a changed table matters most.
  const touches = new Map<string, number>();
  for (const id of recent) for (const other of nearOf(links, id)) if (!kept.has(other)) touches.set(other, (touches.get(other) ?? 0) + 1);
  const first = new Set(newest.flatMap((id) => [...nearOf(links, id)]));
  // A changed node there was no room for must not come back looking unchanged.
  const direct = [...touches.keys()]
    .filter((id) => !all.has(id))
    .sort((a, b) => Number(first.has(b)) - Number(first.has(a)) || touches.get(b)! - touches.get(a)!);
  const busy = new Set([...kept].map((id) => links.lane.get(id)!));
  const fits = room(links, (lane) => (busy.has(lane) ? MAX_BESIDE : MAX_CONNECTED) + spare);
  const connected = new Set(direct.filter(fits));
  const more = touches.size - connected.size;

  const extra = (id: string) => {
    if (all.has(id) || connected.has(id) || !fits(id)) return false;
    connected.add(id);
    return true;
  };
  for (const id of recent) {
    if (links.lane.get(id) !== 'fe') continue;
    // Screen -> route -> table is the whole story, also when only the screen changes.
    for (const route of nearOf(links, id)) {
      if (!kept.has(route) && !connected.has(route)) continue;
      for (const table of nearOf(links, route)) if (links.lane.get(table) === 'db') extra(table);
    }
    if (links.near.has(id)) continue;
    // A screen without data would stand alone: show how one gets there.
    for (const from of links.entries.get(id) ?? []) extra(from);
  }
  return { connected, more };
}

/** A filter that lets at most `max` nodes of each lane through. */
function room(links: Links, max: (lane: Lane) => number): (id: string) => boolean {
  const used = { db: 0, be: 0, fe: 0 };
  return (id) => {
    const lane = links.lane.get(id)!;
    if (used[lane] >= max(lane)) return false;
    used[lane]++;
    return true;
  };
}
