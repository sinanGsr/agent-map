// Where does a step of the agent happen on the map? Pure, unit-tested: step + graph in, node ids and,
// for a screen, the piece of it out. A wrong pointer is worse than a vague one: when the change does not
// say clearly which button it is about, the answer is the whole card.
import type { AgentStep } from '../../src/shared/chat';
import type { FlowGraph, FlowNode, WireItem } from '../../src/shared/flow';
import { clean, type Lang } from '../../src/flow/text';
import { extractWire, type WireFact } from '../../src/flow/wire';

export interface AgentTarget {
  /** Nodes the step works on. Several: it cannot be told which of them. Empty: the file is on no card. */
  nodes: string[];
  /** The change names them itself: all of them are meant, however many. */
  certain?: boolean;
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
interface Index {
  byId: Map<string, FlowNode>;
  /** Without tables: a file gives those no color. */
  byFile: Map<string, FlowNode[]>;
  tablesIn: Map<string, FlowNode[]>;
  /** By name in lower case. */
  tables: Map<string, FlowNode[]>;
  /** By method and path, those without code too. */
  routes: Map<string, FlowNode[]>;
}
const indexes = new WeakMap<FlowGraph, Index>();
function indexOf(graph: FlowGraph): Index {
  let index = indexes.get(graph);
  if (!index) {
    index = { byId: new Map(), byFile: new Map(), tablesIn: new Map(), tables: new Map(), routes: new Map() };
    for (const n of graph.nodes) {
      index.byId.set(n.id, n);
      add(n.kind === 'table' ? index.tablesIn : index.byFile, n.file, n);
      if (n.method) add(index.routes, routeKey({ method: n.method, path: pathParts(n.label) }), n);
      if (n.kind === 'table') add(index.tables, n.label.toLowerCase(), n);
    }
    indexes.set(graph, index);
  }
  return index;
}

function add(map: Map<string, FlowNode[]>, key: string, n: FlowNode): void {
  const list = map.get(key);
  if (list) list.push(n);
  else map.set(key, [n]);
}

/** Nodes that run a file and exist in this graph. */
function ownersOf(graph: FlowGraph, file: string): string[] {
  const list = graph.owners[file];
  if (!list) return [];
  const { byId } = indexOf(graph);
  return [...new Set(list.map((i) => graph.ownerIds[i]))].filter((id) => byId.has(id));
}

/** The cards a file belongs to. */
export function nodesTouched(graph: FlowGraph, file: string): string[] {
  const own = (indexOf(graph).byFile.get(file) ?? []).map((n) => n.id);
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
  const at = nodesAt(graph, step.file, step);
  const { nodes } = at;
  if (step.action !== 'edit' && step.action !== 'wait') return at;
  const lang = langOf(step.file);
  if (!lang) return at;
  // A component may be part of several screens: the first one showing the changed piece will do.
  let vague = at;
  for (const id of nodes) {
    const wire = indexOf(graph).byId.get(id)?.wire;
    if (!wire?.length) continue;
    const found = findPiece(wire, step.before ?? '', step.after ?? '', lang);
    if (found.item !== undefined) return { ...found, nodes: [id, ...nodes.filter((n) => n !== id)] };
    if (found.piece && !vague.piece) vague = { ...found, nodes };
  }
  return vague;
}

function nodesAt(graph: FlowGraph, file: string, step: AgentStep): AgentTarget {
  const { byId, byFile, tablesIn, tables } = indexOf(graph);
  const own = byFile.get(file) ?? [];
  const touched = nodesTouched(graph, file);
  // A file that only screens run makes no routes, whatever it looks like.
  if (own.length ? own.some((n) => n.kind === 'endpoint') : !touched.some((id) => byId.get(id)!.lane === 'fe')) {
    const named = routesNamed(graph, own.filter((n) => n.kind === 'endpoint'), step.before ?? '', step.after ?? '');
    if (named) return named;
  }
  if (!own.length) {
    // A migration is on no card, but it says which table it changes.
    const names = definedTables(file, step.before ?? '', step.after ?? '');
    const named = names.flatMap((name) => tables.get(name) ?? []).map((n) => n.id);
    if (named.length) return { nodes: named, certain: true };
    // A table the map does not know yet: the one written above it would be the wrong one.
    if (names.length && !touched.length) return { nodes: [] };
  }
  // Tables get no color from a file, but in a schema they are what is being worked on.
  const list = own.length ? own : touched.length ? [] : (tablesIn.get(file) ?? []);
  if (list.length > 1 && step.line) {
    const above = list.filter((n) => n.line <= step.line!).sort((a, b) => b.line - a.line)[0];
    if (above) return { nodes: [above.id] };
  }
  return { nodes: touched.length ? touched : list.map((n) => n.id) };
}

// ---------- which route ----------

/** The change is cut off here (toolFacts.ts): what only the other text has may simply lie behind the cut. */
const CLIPPED = 2000;

interface RouteName {
  method: string;
  /** Parts of the path; every parameter is ":". */
  path: string[];
}
const VERB = '(get|post|put|patch|delete)';
const PATH = '["\'`]([^"\'`\\n]*)["\'`]';
/**
 * Lines that make a route. A path after a dot starts with "/", and something follows it: `cache.get('users')`
 * is no route. Neither is `api.put('/users', data)`, which calls one, nor Retrofit's `@PUT("users")`.
 */
const ROUTES: { re: RegExp; read: (m: RegExpMatchArray) => [string, string] }[] = [
  { re: new RegExp(`\\b(?:\\w*(?:app|router|routes?|server|fastify|bp|blueprint)|r)\\.${VERB}\\(\\s*["'\`]((?:/[^"'\`\\n]*)?)["'\`]\\s*[,)]`, 'gi'), read: (m) => [m[1], m[2]] },
  { re: new RegExp(`\\bRoute::${VERB}\\(\\s*${PATH}`, 'g'), read: (m) => [m[1], m[2]] },
  { re: new RegExp(`@(Get|Post|Put|Patch|Delete)(?:Mapping)?\\(\\s*(?:${PATH})?\\s*\\)`, 'g'), read: (m) => [m[1], m[2] ?? ''] },
  { re: new RegExp(`\\.route\\(\\s*${PATH}\\s*,\\s*methods\\s*=\\s*[[(]\\s*["'](\\w+)["']\\s*,?\\s*[\\])]`, 'g'), read: (m) => [m[2], m[1]] },
  { re: /\bHandle(?:Func)?\(\s*["`](GET|POST|PUT|PATCH|DELETE) ([^"`\n]*)["`]/g, read: (m) => [m[1], m[2]] },
];

const pathParts = (path: string) => path.split('/').filter(Boolean).map((p) => (/^[:{<[*$]/.test(p) ? ':' : p.toLowerCase()));
const routeKey = (r: RouteName) => `${r.method} ${r.path.join('/')}`;

function routesIn(text: string): Map<string, RouteName> {
  const out = new Map<string, RouteName>();
  for (const { re, read } of ROUTES) {
    for (const m of text.matchAll(re)) {
      const [method, path] = read(m);
      const r = { method: method.toUpperCase(), path: pathParts(path) };
      out.set(routeKey(r), r);
    }
  }
  return out;
}

/**
 * The cards of the routes named in the change. The line cannot tell: a new route is put in front of another
 * one, and then the line is that of its neighbour. null: the change names none, ask the line.
 */
function routesNamed(graph: FlowGraph, own: FlowNode[], before: string, after: string): AgentTarget | null {
  const [old, now] = [routesIn(before), routesIn(after)];
  const only = (a: typeof old, b: typeof old, other: string) => (other.length >= CLIPPED ? [] : [...a].filter(([key]) => !b.has(key)).map(([, r]) => r));
  const added = only(now, old, before);
  const removed = only(old, now, after);
  const cards = (list: RouteName[]) => [...new Set(list.flatMap((r) => cardOfRoute(graph, own, r)))];
  // Renamed: until the next scan the map has it under the old name.
  for (const list of [added, removed]) {
    const nodes = cards(list);
    if (nodes.length) return { nodes, certain: true };
  }
  if (added.length) return own.length > 1 ? { nodes: own.map((n) => n.id) } : null; // the map does not know it yet
  const both = [...new Map([...old, ...now]).values()];
  const nodes = both.length === 1 ? cards(both) : [];
  return nodes.length ? { nodes } : null;
}

/** Its route in this file, or the call for which no route was found. */
function cardOfRoute(graph: FlowGraph, own: FlowNode[], r: RouteName): string[] {
  const here = new Set(own.map((n) => n.id));
  const paths = own.map((n) => pathParts(n.label));
  // The file has only the end of the path. The beginning is one that all its routes share; without any, there is none.
  const hits = new Set<string>();
  for (let n = 0; n === 0 || (paths.length && paths.every((p) => p.length >= n && p[n - 1] === paths[0][n - 1] && p[n - 1] !== ':')); n++) {
    const path = [...(paths[0] ?? []).slice(0, n), ...r.path];
    for (const node of indexOf(graph).routes.get(routeKey({ method: r.method, path })) ?? []) {
      if (here.has(node.id) || node.kind === 'missing' || node.kind === 'api') hits.add(node.id);
    }
  }
  return hits.size === 1 ? [...hits] : [];
}

// ---------- which table ----------

/** Text about tables, not a change of them. */
const NO_SCHEMA = /\.(?:mdx?|txt|rst)$|(?:^|\/)(?:tests?|__tests__|spec)\/|[._](?:test|spec)\.\w+$/i;
/** `users`, `"users"`, `public.users`, and `\"users\"` inside a string. */
const SQL_NAME = '(?:["`[\\\\]*\\w+["`\\]\\\\]*\\.)?["`[\\\\]*(\\w+)';
/** Only what defines or alters a table. A query is work on the route that runs it. */
const DEFINES = new RegExp(
  [
    `\\b(?:CREATE\\s+(?:UNLOGGED\\s+)?|ALTER\\s+|DROP\\s+)TABLE\\s+(?:IF\\s+(?:NOT\\s+)?EXISTS\\s+)?(?:ONLY\\s+)?${SQL_NAME}`,
    // Knex, Sequelize, TypeORM, Alembic, Rails, Laravel, Drizzle. A bare `.table('users')` is a query.
    `(?:\\b(?:createTable(?:IfNotExists)?|alterTable|dropTable(?:IfExists)?|renameTable|addColumn|removeColumn|changeColumn|dropColumn|create_table|drop_table|alter_column|add_column|drop_column|(?:pg|mysql|sqlite)Table)|\\bschema\\s*\\.\\s*table|\\bSchema::(?:create|table|drop(?:IfExists)?))\\s*\\(?\\s*["'\`:](?:\\w+\\.)?(\\w+)`,
    `\\b__tablename__\\s*=\\s*["'](\\w+)`,
  ].join('|'),
  'gi',
);
const MODEL = /^[ \t]*model\s+(\w+)\s*\{/gm;

/** Names, in lower case, of the tables whose definition differs between the two texts. */
function definedTables(file: string, before: string, after: string): string[] {
  if (NO_SCHEMA.test(file)) return [];
  const [old, now] = [definitions(file, before), definitions(file, after)];
  const cut = before.length >= CLIPPED || after.length >= CLIPPED;
  // An edit often repeats the table next to it, to say where it goes. That one stays as it was.
  const differs = (list: Definition[], other: Definition[]) => list.filter((d) => !other.some((o) => o.text === d.text || (cut && o.name === d.name && (o.text.startsWith(d.text) || d.text.startsWith(o.text)))) && !(cut && !other.some((o) => o.name === d.name)));
  return [...new Set([...differs(old, now), ...differs(now, old)].map((d) => d.name))];
}

interface Definition {
  name: string;
  /** Up to the next definition. */
  text: string;
}

function definitions(file: string, code: string): Definition[] {
  const text = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*(?:--|\/\/|#).*$/gm, '');
  const prisma = file.endsWith('.prisma');
  let hits = [...text.matchAll(prisma ? MODEL : DEFINES)];
  // Kysely: `createTable('orders').addColumn('status', …)`. There the name after addColumn is not a table.
  if (hits.some((m) => /^(?:create|alter)Table/.test(m[0]))) hits = hits.filter((m) => !/^\w+Column/.test(m[0]));
  return hits.map((m, i) => {
    const rest = text.slice(m.index, hits[i + 1]?.index);
    // What follows the definition is not part of it.
    const part = rest.slice(0, rest.search(/^(?:CREATE|ALTER|DROP)\b/i.test(rest) ? /;/ : /\n[)}]/) >>> 0).trim();
    const mapped = prisma ? /@@map\(\s*(?:name:\s*)?"([^"]+)"/.exec(part)?.[1] : undefined;
    return { name: (mapped ?? m[1] ?? m[2] ?? m[3]).toLowerCase(), text: part };
  });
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
