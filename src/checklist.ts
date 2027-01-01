// Screens the user ticked as tested. A tick holds as long as all code behind the screen is what it was at the click.
// It is kept with a stamp of that code, so a change is noticed whoever made it, also while the editor was closed.
// A stale tick is a false statement: when in doubt, it goes.
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { mapLimit } from './flow/walk';
import type { FlowGraph } from './shared/flow';

const AT_ONCE = 16;

interface Index {
  /** Node id -> the files it runs. */
  files: Map<string, string[]>;
  /** Node id -> what it uses: routes, tables. Not the screens it opens, they have a tick of their own. */
  uses: Map<string, string[]>;
}

/** The graph lists the nodes of each file. Turned around once per graph, or every screen would walk through all files. */
const indexes = new WeakMap<FlowGraph, Index>();

function indexOf(graph: FlowGraph): Index {
  const known = indexes.get(graph);
  if (known) return known;
  const index: Index = { files: new Map(), uses: new Map() };
  const add = (map: Map<string, string[]>, id: string, value: string) => {
    const list = map.get(id);
    if (list) list.push(value);
    else map.set(id, [value]);
  };
  for (const [file, positions] of Object.entries(graph.owners)) for (const i of positions) add(index.files, graph.ownerIds[i], file);
  // A table runs no code, but the file that declares it counts. A route that was not found has no file.
  for (const n of graph.nodes) if (n.file) add(index.files, n.id, n.file);
  for (const e of graph.edges) if (e.kind !== 'nav') add(index.uses, e.from, e.to);
  indexes.set(graph, index);
  return index;
}

/** Files with code the screen runs, and with the routes, jobs and tables it leads to. Sorted. */
export function filesBehind(graph: FlowGraph, screen: string): string[] {
  const { files, uses } = indexOf(graph);
  const out = new Set<string>();
  const reached = new Set([screen]);
  // A set also visits what is added to it on the way.
  for (const id of reached) {
    for (const file of files.get(id) ?? []) out.add(file);
    for (const next of uses.get(id) ?? []) reached.add(next);
  }
  return [...out].sort();
}

export interface ChecklistHost {
  /** The newest. */
  graph(): FlowGraph | undefined;
  /** File key -> absolute path. */
  locate(key: string): string | undefined;
  /** Screen id -> stamp. */
  load(): Record<string, string>;
  save(ticks: Record<string, string>): void;
  /** Ticked screen ids, sorted. Only when they are different from the last time. */
  changed(ids: string[]): void;
}

export class Checklist {
  private ticks: Map<string, string>;
  /** Everything that reads or changes the ticks waits here for its turn. */
  private queue: Promise<unknown> = Promise.resolve();
  /** A check that has not begun yet, with nothing behind it in the queue. */
  private waiting: Promise<void> | undefined;
  /** Absolute path -> content hash, and the state of the file it was made from. */
  private readonly hashes = new Map<string, { state: string; hash: string }>();

  constructor(private readonly host: ChecklistHost) {
    this.ticks = new Map(Object.entries(host.load()));
  }

  ids(): string[] {
    return [...this.ticks.keys()].sort();
  }

  /** A new webview: tell it again. */
  tell(): void {
    this.host.changed(this.ids());
  }

  /** The user ticks or unticks. */
  set(screen: string, on: boolean): Promise<void> {
    const clicked = Date.now();
    this.waiting = undefined; // a check asked for from now on has to come after this tick
    return this.inTurn(async () => {
      const next = new Map(this.ticks);
      if (on) {
        const graph = this.host.graph();
        if (!graph || !screensOf(graph).has(screen)) return;
        next.set(screen, (await this.stamps(graph, [screen], clicked)).get(screen)!);
      } else next.delete(screen);
      this.keep(next);
    });
  }

  /** Files or the graph may have changed: clear what is no longer true. */
  check(): Promise<void> {
    return (this.waiting ??= this.inTurn(async () => {
      this.waiting = undefined; // files are read from here on: a later change needs a check of its own
      const graph = this.ticks.size ? this.host.graph() : undefined;
      const screens = graph && screensOf(graph);
      if (!screens?.size) return; // no screen at all: a folder may just be loading
      const now = await this.stamps(graph!, this.ids().filter((id) => screens.has(id)));
      this.keep(new Map([...this.ticks].filter(([id, stamp]) => now.get(id) === stamp)));
    }));
  }

  private inTurn(run: () => Promise<void>): Promise<void> {
    const done = this.queue.then(run);
    this.queue = done.catch(() => undefined); // the next one runs all the same
    return done;
  }

  private keep(next: Map<string, string>): void {
    const old = this.ticks;
    if (next.size === old.size && [...next].every(([id, stamp]) => old.get(id) === stamp)) return;
    const before = this.ids().join('\n');
    this.ticks = next;
    this.host.save(Object.fromEntries(next));
    if (this.ids().join('\n') !== before) this.tell();
  }

  /** Screen -> hash over the files behind it and what is in them. Each file is looked at once, however many screens share it. */
  private async stamps(graph: FlowGraph, screens: string[], clicked?: number): Promise<Map<string, string>> {
    const behind = new Map(screens.map((id) => [id, filesBehind(graph, id)]));
    const files = [...new Set([...behind.values()].flat())];
    const contents = await mapLimit(files, AT_ONCE, (key) => this.contentOf(key, clicked));
    const contentOf = new Map(files.map((key, i) => [key, contents[i]]));
    return new Map([...behind].map(([id, keys]) => {
      const hash = createHash('sha1');
      for (const key of keys) hash.update(`${key}\0${contentOf.get(key)}\n`);
      return [id, hash.digest('hex')];
    }));
  }

  /**
   * The content and not the time, so that going to another branch and back changes nothing. A file that changed after
   * the click is not what the user tested: it gets a value that never comes again, and the next check clears the tick.
   */
  private async contentOf(key: string, clicked = Infinity): Promise<string> {
    const file = this.host.locate(key);
    if (!file) return 'missing';
    try {
      const { state, changedAt } = await stateOf(file);
      if (changedAt > clicked) return randomUUID();
      const known = this.hashes.get(file);
      if (known?.state === state) return known.hash;
      const hash = createHash('sha1').update(await fs.readFile(file)).digest('hex');
      if ((await stateOf(file)).state !== state) return randomUUID(); // changed while it was read
      this.hashes.set(file, { state, hash });
      return hash;
    } catch {
      return 'missing';
    }
  }
}

const screensOf = (graph: FlowGraph) => new Set(graph.nodes.filter((n) => n.kind === 'screen').map((n) => n.id));

async function stateOf(file: string): Promise<{ state: string; changedAt: number }> {
  const s = await fs.stat(file);
  // Whole milliseconds, like the time of the click. ctime, because mtime can be set to anything.
  return { state: `${s.mtimeMs} ${s.ctimeMs} ${s.size}`, changedAt: Math.floor(s.ctimeMs) };
}
