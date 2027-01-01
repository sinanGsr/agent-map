// "2 calls no longer match a route". Compares the analyzer with itself: a call that found its route before
// Claude's work and finds none now. Pure, unit-tested. The code is read with patterns, so a lost call is a
// reason to look, not a proven mistake: word it as "no longer match", never as "broken".
import { matchScore, parseUrl } from '../flow/paths';
import type { FlowEdge, FlowGraph, FlowNode } from '../shared/flow';

export interface LostCall {
  /** The screen. */
  from: string;
  /** What the call goes to now: a node of kind "missing". */
  to: string;
  /** Before: "GET /boats/:id". */
  route: string;
  /** Now: "GET /boat/:id". */
  call: string;
  file: string;
  line: number;
}

/** One call, before and after. */
interface Pair {
  old: FlowEdge;
  now: FlowEdge;
}
type Nodes = Map<string, FlowNode>;

export const lostCalls = (before: FlowGraph, after: FlowGraph): LostCall[] => describe(before, after, lostPairs(before, after));

function describe(before: FlowGraph, after: FlowGraph, pairs: Pair[]): LostCall[] {
  const was = byId(before);
  const is = byId(after);
  return pairs.map(({ old, now }) => ({ from: now.from, to: now.to, route: nameOf(was.get(old.to)!), call: nameOf(is.get(now.to)!), file: now.file, line: now.line }));
}

function lostPairs(before: FlowGraph, after: FlowGraph): Pair[] {
  if (!comparable(before, after)) return [];
  const was = byId(before);
  const is = byId(after);
  // What goes where it went before is settled, wherever in the code it is now. This also takes out the calls
  // that were missing already.
  const key = (e: FlowEdge) => `${e.from}\n${e.to}\n${e.source}`;
  const beforeKeys = new Set(before.edges.filter(isCall).map(key));
  const afterKeys = new Set(after.edges.filter(isCall).map(key));
  const place = (e: FlowEdge) => `${e.from}\n${e.file}`;
  const gone = groupBy(before.edges.filter((e) => isCall(e) && was.has(e.to) && !afterKeys.has(key(e))), place);
  const come = groupBy(after.edges.filter((e) => isCall(e) && is.has(e.to) && !beforeKeys.has(key(e))), place);

  const routes = after.nodes.filter((n) => n.kind === 'endpoint');
  const out: Pair[] = [];
  for (const [at, news] of come) {
    if (!news.some((e) => is.get(e.to)!.kind === 'missing')) continue;
    // Every call takes part, also those that are fine: they must not leave their partner to a lost one.
    for (const pair of pairUp(gone.get(at) ?? [], news, was, is)) {
      const now = is.get(pair.now.to)!;
      if (pair.old.source === 'ai' || was.get(pair.old.to)!.kind !== 'endpoint' || now.kind !== 'missing') continue;
      // The analyzer draws nothing when two routes fit equally well. That call does match, only not one route.
      if (!routes.some((r) => fits(now, r))) out.push(pair);
    }
  }
  return out;
}

/** Without a whole view of both sides, a missing route says nothing about the code. */
function comparable(before: FlowGraph, after: FlowGraph): boolean {
  if ([before, after].some((g) => g.limit !== undefined || g.api || !g.nodes.some((n) => n.kind === 'endpoint'))) return false;
  const keys = (g: FlowGraph) => g.roots.map((r) => r.key).sort().join('\n');
  return keys(before) === keys(after);
}

/**
 * Which old call is which new one, for the calls of one screen in one file: the best fit first, each used once.
 * A call with another path and another method is taken for a new one, not for a changed one.
 */
function pairUp(olds: FlowEdge[], news: FlowEdge[], was: Nodes, is: Nodes): Pair[] {
  const options = olds.flatMap((old) =>
    news.map((now) => {
      const a = was.get(old.to)!;
      const b = is.get(now.to)!;
      // A score, not "equal": the route may be /api/v1/boats where the call says /boats.
      return { old, now, path: matchScore(segments(b), segments(a)), method: sameMethod(a, b), lines: Math.abs(old.line - now.line) };
    }),
  );
  const used = new Set<FlowEdge>();
  return options
    .filter((o) => o.path > 0 || o.method)
    .sort((a, b) => b.path - a.path || Number(b.method) - Number(a.method) || a.lines - b.lines)
    .filter(({ old, now }) => !used.has(old) && !used.has(now) && used.add(old).add(now));
}

/**
 * Remembers how the calls were before Claude's work. It cannot know who caused a later graph, so it keeps
 * comparing after the work: a call the user loses by hand, or by changing the branch, is reported too.
 */
export class CallWatch {
  private newest?: FlowGraph;
  private base?: FlowGraph;
  private busy = false;
  /** What the user hides, as of the newest graph. */
  private hidden = '';
  /** Asked for often, worked out once per graph. */
  private open?: Pair[];

  /** Every graph that arrives, in order. */
  graph(g: FlowGraph, hidden = ''): void {
    // A route the user hides is still in the code. So start anew from this graph, but keep the warnings there are.
    if (hidden !== this.hidden && this.newest) this.base = this.withOpen(g);
    this.hidden = hidden;
    this.newest = g;
    // The map was opened while Claude works: this is the earliest state there is.
    if (this.busy) this.base ??= g;
    this.open = undefined;
  }

  /** Claude works, or has finished. Called often with the same value. */
  working(on: boolean): void {
    if (on === this.busy) return;
    if (on) this.base = this.withOpen(this.newest);
    this.busy = on;
    this.open = undefined;
  }

  /**
   * What to warn about now. Right after the work this may be a graph from before the last edit: if nothing
   * drawn changed, no other one comes. If one does come, the answer follows it.
   */
  lost(): LostCall[] {
    const pairs = this.pairs();
    return pairs.length ? describe(this.base!, this.newest!, pairs) : [];
  }

  /** The user closed the warning: these do not come back until new work. */
  dismiss(): void {
    // From here on they count as calls that were missing before.
    if (this.pairs().length) this.base = this.newest;
    this.open = undefined;
  }

  private pairs(): Pair[] {
    if (this.busy || !this.base || !this.newest) return [];
    return (this.open ??= lostPairs(this.base, this.newest));
  }

  /** A graph, but with the calls still lost going to their old routes, so that new work does not hide them. */
  private withOpen(g: FlowGraph | undefined): FlowGraph | undefined {
    const pairs = this.pairs();
    if (!g || !pairs.length) return g;
    const was = byId(this.base!);
    const nodes = byId(g);
    for (const { old } of pairs) nodes.set(old.to, was.get(old.to)!);
    const call = (e: FlowEdge) => [e.from, e.to, e.source, e.file, e.line].join('\n');
    const back = new Map(pairs.map(({ old, now }) => [call(now), old.to]));
    return { ...g, nodes: [...nodes.values()], edges: g.edges.map((e) => (isCall(e) && back.has(call(e)) ? { ...e, to: back.get(call(e))! } : e)) };
  }
}

const isCall = (e: FlowEdge) => e.kind === 'call';
const byId = (g: FlowGraph): Nodes => new Map(g.nodes.map((n) => [n.id, n]));
const nameOf = (n: FlowNode) => (n.method ? `${n.method} ${n.label}` : n.label);
const segments = (n: FlowNode) => parseUrl(n.label).segments;

/** ANY: the code does not say. A cloud function (CALL) is no HTTP route. */
function sameMethod(a: FlowNode, b: FlowNode): boolean {
  const [x, y] = [a.method ?? 'ANY', b.method ?? 'ANY'];
  return x === y || ((x === 'ANY' || y === 'ANY') && x !== 'CALL' && y !== 'CALL');
}

/** Cloud functions are found by their exact name, so there two can never fit. */
const fits = (call: FlowNode, route: FlowNode) => call.method !== 'CALL' && sameMethod(call, route) && matchScore(segments(call), segments(route)) > 0;

function groupBy(edges: FlowEdge[], key: (e: FlowEdge) => string): Map<string, FlowEdge[]> {
  const out = new Map<string, FlowEdge[]>();
  for (const e of edges) {
    const list = out.get(key(e));
    if (list) list.push(e);
    else out.set(key(e), [e]);
  }
  return out;
}
