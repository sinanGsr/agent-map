// Reads the source files of all roots and turns them into a graph. Runs in a worker thread (worker.ts),
// or directly from a test. Uses plain `fs`, not the VS Code API, which workers do not have.
import * as path from 'node:path';
import { isHidden } from '../model/hidden';
import type { FlowGraph, FlowRoot } from '../shared/flow';
import { StringPool } from './compact';
import { AT_ONCE, Disk } from './disk';
import { extract, LANG_BY_EXT, type FileFacts } from './extract';
import { buildGraph } from './link';
import { MANIFEST, mapLimit, Walker } from './walk';

export { mapLimit } from './walk';

export interface ScanRoot {
  key: string;
  dir: string;
}

/** What the file watcher saw since the last scan, as file keys ("<root>/<path>"). */
export interface Changes {
  /** Files with new content. */
  edited: string[];
  /** Files or folders that came or went. */
  moved: string[];
}

const MAX_BYTES = 600_000;

interface Entry {
  stamp: string;
  /** Null: nothing to see in it (too big, or compiled output). */
  facts: FileFacts | null;
  manifest?: string;
}

/** Parsed files survive between scans, so after an edit only the changed files are read again. */
export class FlowScanner {
  private cache = new Map<string, Entry>();
  private walkers: Walker[] = [];
  /** Folders and hidden paths of the last scan. */
  private input = '';
  /** The last graph, as long as nothing it was made from has changed. */
  private graph: FlowGraph | undefined;
  private readonly strings = new StringPool();

  constructor(private readonly disk = new Disk()) {}

  /**
   * Without `changes` every file is looked at (its date and size). With them only those files are: for a big project
   * that is thousands of disk accesses less per edit. Gives the very same object back when nothing changed.
   */
  async scan(roots: ScanRoot[], hidden: string[], changes?: Changes): Promise<FlowGraph> {
    const input = JSON.stringify([roots, hidden]);
    if (input !== this.input) {
      changes = undefined;
      this.graph = undefined;
      this.input = input;
      this.strings.clear();
    }
    if (!changes) {
      this.walkers = roots.map((root) => new Walker(root.dir, this.disk, (rel) => isHidden(`${root.key}/${rel}`, hidden)));
    }
    try {
      return await this.update(roots, changes);
    } catch (err) {
      this.input = ''; // half done: look at everything next time
      throw err;
    }
  }

  private async update(roots: ScanRoot[], changes: Changes | undefined): Promise<FlowGraph> {
    const files = new Map<string, FileFacts>();
    const manifests = new Map<string, string>();
    const next: typeof this.cache = new Map();
    const unread = new Map<string, number>();
    const touched = new Set(changes && [...changes.edited, ...changes.moved]);
    let limit = 0;

    for (const [n, root] of roots.entries()) {
      const prefix = root.key + '/';
      const walker = this.walkers[n];
      if (changes) {
        // An edit of a file we never saw: its creation was missed.
        const moved = [...changes.moved, ...changes.edited.filter((k) => !this.cache.has(k))];
        walker.forget(moved.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)));
      }
      const { paths, cut, unread: here, fresh } = await walker.walk();
      for (const [language, count] of here) unread.set(language, (unread.get(language) ?? 0) + count);
      if (cut) limit += paths.length;

      const keys = paths.map((rel) => prefix + rel);
      const look = (i: number) => fresh.size > 0 && fresh.has(paths[i].slice(0, Math.max(0, paths[i].lastIndexOf('/'))));
      const open: number[] = [];
      keys.forEach((key, i) => {
        if (!changes || touched.has(key) || !this.cache.has(key) || look(i)) open.push(i);
      });
      const read = new Map<number, Entry | undefined>();
      await mapLimit(open, AT_ONCE, async (i) => void read.set(i, await this.read(keys[i], path.join(root.dir, paths[i]), touched.has(keys[i]))));

      // Filled in listing order, whatever finished first: the same code must always give the same graph.
      keys.forEach((key, i) => {
        const entry = read.has(i) ? read.get(i) : this.cache.get(key);
        if (!entry) return;
        next.set(key, entry);
        if (entry.manifest !== undefined) manifests.set(key, entry.manifest);
        if (entry.facts) files.set(key, entry.facts);
      });
    }

    const [most] = [...unread].sort((a, b) => b[1] - a[1]);
    const before = this.graph;
    const same = before && this.sameFiles(next) && before.limit === (limit || undefined) &&
      before.unread?.language === most?.[0] && before.unread?.files === most?.[1];
    this.cache = next;
    if (same) return before;

    const graph = buildGraph({ files, manifests });
    graph.roots = roots.map((r): FlowRoot => ({ key: r.key, stack: stackOf(r.key, manifests) }));
    if (limit) graph.limit = limit;
    if (most) graph.unread = { language: most[0], files: most[1] };
    return (this.graph = graph);
  }

  /** The same files in the same order, with the same facts: read() keeps the old ones if nothing new is in them. */
  private sameFiles(next: Map<string, Entry>): boolean {
    if (next.size !== this.cache.size) return false;
    const old = this.cache.entries();
    for (const [key, entry] of next) {
      const [oldKey, was] = old.next().value!;
      if (key !== oldKey || entry.facts !== was.facts || entry.manifest !== was.manifest) return false;
    }
    return true;
  }

  /** `force`: the watcher saw a change, so read it even if date and size are the same. */
  private async read(key: string, abs: string, force: boolean): Promise<Entry | undefined> {
    const name = path.basename(abs);
    try {
      const stat = await this.disk.stat(abs);
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      const known = this.cache.get(key);
      if (!force && known?.stamp === stamp) return known;
      if (MANIFEST.test(name)) return { stamp, facts: null, manifest: await this.disk.read(abs) };
      if (stat.size > MAX_BYTES) return { stamp, facts: null };
      const text = await this.disk.read(abs);
      // Compiled output next to its source (functions/lib/index.js) would double every endpoint.
      const compiled = /\/\/# sourceMappingURL=\S+\s*$/.test(text.slice(-300));
      const facts = compiled ? null : this.strings.compact(extract(text, LANG_BY_EXT[name.split('.').pop()!]));
      // Most edits inside a line change nothing the map shows. Then nothing has to be linked again.
      if (facts && known?.facts && JSON.stringify(facts) === JSON.stringify(known.facts)) return { stamp, facts: known.facts };
      return { stamp, facts };
    } catch {
      return undefined; // deleted or unreadable since the folder was listed: leave it out
    }
  }
}

const STACKS: [RegExp, string][] = [
  [/"next"\s*:/, 'Next.js'], [/"react-native"\s*:/, 'React Native'], [/"nuxt"\s*:/, 'Nuxt'], [/"@sveltejs\/kit"\s*:/, 'SvelteKit'],
  [/"@(?:remix-run|react-router)\/dev"\s*:/, 'Remix'], [/"vue"\s*:/, 'Vue'], [/"@angular\/core"\s*:/, 'Angular'], [/"react"\s*:/, 'React'],
  [/"@nestjs\/core"\s*:/, 'NestJS'], [/"firebase-functions"\s*:/, 'Firebase Functions'], [/"fastify"\s*:/, 'Fastify'], [/"express"\s*:/, 'Express'],
  [/^flutter:|sdk:\s*flutter/m, 'Flutter'], [/^module\s/m, 'Go'],
  [/\bfastapi\b/i, 'FastAPI'], [/\bdjango\b/i, 'Django'], [/\bflask\b/i, 'Flask'], [/laravel\/framework/, 'Laravel'],
];

function stackOf(root: string, manifests: Map<string, string>): string {
  const found = new Set<string>();
  for (const [key, text] of manifests) {
    if (!key.startsWith(root + '/')) continue;
    for (const [re, name] of STACKS) {
      if (re.test(text) && !(name === 'React' && (found.has('Next.js') || found.has('React Native')))) found.add(name);
    }
  }
  return [...found].slice(0, 3).join(' + ');
}
