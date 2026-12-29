// Reads the source files of all roots and turns them into a graph. Runs in a worker thread (worker.ts),
// or directly from a test. Uses plain `fs`, not the VS Code API, which workers do not have.
import { promises as fs, type Dirent } from 'node:fs';
import * as path from 'node:path';
import { isExcluded } from '../model/exclude';
import { isHidden } from '../model/hidden';
import type { FlowGraph, FlowRoot } from '../shared/flow';
import { extract, LANG_BY_EXT, type FileFacts } from './extract';
import { buildGraph } from './link';

export interface ScanRoot {
  key: string;
  dir: string;
}

const MAX_FILES = 12_000;
const MAX_BYTES = 600_000;
/** Files read at the same time. More gains nothing and costs memory. */
const AT_ONCE = 32;
/** Languages we cannot read, to say so instead of "nothing found". */
const UNREAD: Record<string, string> = {
  rb: 'Ruby', cs: 'C#', vb: 'Visual Basic', fs: 'F#', rs: 'Rust', astro: 'Astro', ex: 'Elixir', exs: 'Elixir', erl: 'Erlang', scala: 'Scala', clj: 'Clojure',
  c: 'C or C++', cc: 'C or C++', cpp: 'C or C++', hpp: 'C or C++', m: 'Objective-C', lua: 'Lua', r: 'R', jl: 'Julia', hs: 'Haskell', zig: 'Zig', html: 'plain HTML',
};
const MANIFEST = /^(package\.json|pubspec\.yaml|go\.mod|requirements\.txt|pyproject\.toml|composer\.json)$/;
/** Tests and generated code show links that do not exist in the running app. */
const SKIP = /(\.(test|spec|stories|d|g|freezed|gr|config|mocks?|min)\.\w+$)|_test\.(go|dart|py)$|(^|\/)(tests?|__tests__|__mocks__|integration_test|testing|e2e|mocks|fixtures|vendor|rollback|venv|\.venv|site-packages|Pods|\.[\w-]+)\//;

interface Entry {
  stamp: string;
  facts: FileFacts | null;
}

/** Parsed files survive between scans, so after an edit only the changed files are read again. */
export class FlowScanner {
  private cache = new Map<string, Entry>();

  async scan(roots: ScanRoot[], hidden: string[]): Promise<FlowGraph> {
    const files = new Map<string, FileFacts>();
    const manifests = new Map<string, string>();
    const next: typeof this.cache = new Map();
    const unread = new Map<string, number>();
    let limit = 0;

    for (const root of roots) {
      const { paths, cut } = await walk(root.dir, (rel) => isHidden(`${root.key}/${rel}`, hidden), unread);
      if (cut) limit += paths.length;
      const read = await mapLimit(paths, AT_ONCE, (rel) => this.read(`${root.key}/${rel}`, path.join(root.dir, rel)));
      // Filled in listing order, whatever finished first: the same code must always give the same graph.
      paths.forEach((rel, i) => {
        const key = `${root.key}/${rel}`;
        const file = read[i];
        if (file?.manifest !== undefined) manifests.set(key, file.manifest);
        if (!file?.entry) return;
        next.set(key, file.entry);
        if (file.entry.facts) files.set(key, file.entry.facts);
      });
    }
    this.cache = next;
    const graph = buildGraph({ files, manifests });
    graph.roots = roots.map((r): FlowRoot => ({ key: r.key, stack: stackOf(r.key, manifests) }));
    if (limit) graph.limit = limit;
    const [most] = [...unread].sort((a, b) => b[1] - a[1]);
    if (most) graph.unread = { language: most[0], files: most[1] };
    return graph;
  }

  private async read(key: string, abs: string): Promise<{ manifest?: string; entry?: Entry } | undefined> {
    const name = path.basename(abs);
    try {
      if (MANIFEST.test(name)) return { manifest: await fs.readFile(abs, 'utf8') };
      const stat = await fs.stat(abs);
      if (stat.size > MAX_BYTES) return undefined;
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      const known = this.cache.get(key);
      if (known?.stamp === stamp) return { entry: known };
      const text = await fs.readFile(abs, 'utf8');
      // Compiled output next to its source (functions/lib/index.js) would double every endpoint.
      const compiled = /\/\/# sourceMappingURL=\S+\s*$/.test(text.slice(-300));
      return { entry: { stamp, facts: compiled ? null : extract(text, LANG_BY_EXT[name.split('.').pop()!]) } };
    } catch {
      return undefined; // deleted or unreadable since the folder was listed: leave it out
    }
  }
}

/** Like Promise.all(items.map(run)), with at most `limit` running. Results keep the order of the items. */
export async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
}

/** `cut`: there was more than MAX_FILES. Hidden folders are not even entered, so hiding some makes room. */
async function walk(root: string, skip: (rel: string) => boolean, unread: Map<string, number>): Promise<{ paths: string[]; cut: boolean }> {
  const out: string[] = [];
  // Level by level. All folders of a level are listed at once, then handled in order.
  let level = [''];
  while (level.length && out.length < MAX_FILES) {
    const listed = await mapLimit(level, AT_ONCE, (dir) => fs.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []));
    const deeper: string[] = [];
    for (const [i, entries] of listed.entries()) {
      if (out.length >= MAX_FILES) return { paths: out, cut: true };
      collect(level[i], entries, out, deeper, skip, unread);
    }
    level = deeper;
  }
  return { paths: out, cut: level.length > 0 };
}

function collect(dir: string, entries: Dirent[], out: string[], deeper: string[], skip: (rel: string) => boolean, unread: Map<string, number>): void {
  // Flutter and React Native keep generated native projects next to the real app.
  const wrapped = entries.some((e) => e.name === 'pubspec.yaml' || e.name === 'package.json');
  for (const e of entries) {
    if (wrapped && e.isDirectory() && /^(android|ios|macos|windows|linux)$/.test(e.name)) continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (skip(rel)) continue;
    if (e.isDirectory()) {
      if (!isExcluded(rel) && !SKIP.test(rel + '/')) deeper.push(rel);
    } else if (e.isFile()) {
      const ext = e.name.slice(e.name.lastIndexOf('.') + 1);
      if (MANIFEST.test(e.name) || (LANG_BY_EXT[ext] && !SKIP.test(rel))) out.push(rel);
      else if (UNREAD[ext] && !isExcluded(rel)) unread.set(UNREAD[ext], (unread.get(UNREAD[ext]) ?? 0) + 1);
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
