// Which files of a folder are read, and in which order. Remembers what each folder holds, so that after an edit
// only the folders where something came or went are listed again.
import type { Dirent } from 'node:fs';
import * as path from 'node:path';
import { isExcluded } from '../model/exclude';
import { AT_ONCE, type Disk } from './disk';
import { LANG_BY_EXT } from './extract';

const MAX_FILES = 12_000;
/** Languages we cannot read, to say so instead of "nothing found". */
const UNREAD: Record<string, string> = {
  rb: 'Ruby', cs: 'C#', vb: 'Visual Basic', fs: 'F#', rs: 'Rust', astro: 'Astro', ex: 'Elixir', exs: 'Elixir', erl: 'Erlang', scala: 'Scala', clj: 'Clojure',
  c: 'C or C++', cc: 'C or C++', cpp: 'C or C++', hpp: 'C or C++', m: 'Objective-C', lua: 'Lua', r: 'R', jl: 'Julia', hs: 'Haskell', zig: 'Zig', html: 'plain HTML',
};
export const MANIFEST = /^(package\.json|pubspec\.yaml|go\.mod|requirements\.txt|pyproject\.toml|composer\.json)$/;
/** Tests and generated code show links that do not exist in the running app. */
const SKIP = /(\.(test|spec|stories|d|g|freezed|gr|config|mocks?|min)\.\w+$)|_test\.(go|dart|py)$|(^|\/)(tests?|__tests__|__mocks__|integration_test|testing|e2e|mocks|fixtures|vendor|rollback|venv|\.venv|site-packages|Pods|\.[\w-]+)\//;

const extOf = (name: string) => name.slice(name.lastIndexOf('.') + 1);
const parentOf = (rel: string) => rel.slice(0, Math.max(0, rel.lastIndexOf('/')));

/** An edit of this file can change the map. True as well for what may be a folder that was moved or deleted. */
export function mayMatter(rel: string): boolean {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  if (isExcluded(rel) || SKIP.test(rel)) return false;
  return !name.includes('.') || !!LANG_BY_EXT[extOf(name)] || MANIFEST.test(name);
}

/** What counts in one folder. Paths are relative to the root. */
interface Listing {
  files: string[];
  dirs: string[];
  /** Language -> number of files that cannot be read. */
  unread: Map<string, number>;
}

export interface Walked {
  paths: string[];
  /** There was more than MAX_FILES. Hidden folders are not even entered, so hiding some makes room. */
  cut: boolean;
  unread: Map<string, number>;
  /** Folders that were listed from disk just now. Files in them may be other files than before. */
  fresh: Set<string>;
}

export class Walker {
  private listings = new Map<string, Listing>();

  constructor(
    private readonly root: string,
    private readonly disk: Disk,
    private readonly hidden: (rel: string) => boolean,
  ) {}

  /** Something came or went at these paths: a file, or a folder with all that is in it. */
  forget(rels: string[]): void {
    const old = new Set<string>();
    for (const rel of rels) {
      if (this.listings.has(rel)) for (const dir of this.listings.keys()) if (dir === rel || dir.startsWith(rel + '/')) old.add(dir);
      // A new folder in a new folder: the nearest one we know has to be listed again.
      let dir = parentOf(rel);
      while (dir && !this.listings.has(dir)) dir = parentOf(dir);
      old.add(dir);
    }
    for (const dir of old) this.listings.delete(dir);
  }

  async walk(): Promise<Walked> {
    const out: Walked = { paths: [], cut: false, unread: new Map(), fresh: new Set() };
    const used = new Map<string, Listing>(); // folders that are gone are dropped this way
    // Level by level. All folders of a level are listed first, then handled in order.
    let level = [''];
    while (level.length && !out.cut) {
      const listed = await mapLimit(level, AT_ONCE, async (dir) => this.listings.get(dir) ?? this.list(dir, out.fresh));
      const deeper: string[] = [];
      for (const [i, l] of listed.entries()) {
        if (out.paths.length >= MAX_FILES) {
          out.cut = true;
          break;
        }
        if (!l) continue;
        used.set(level[i], l);
        for (const f of l.files) out.paths.push(f);
        for (const d of l.dirs) deeper.push(d);
        for (const [language, n] of l.unread) out.unread.set(language, (out.unread.get(language) ?? 0) + n);
      }
      level = deeper;
    }
    this.listings = used;
    return out;
  }

  /** Undefined: not readable right now. Not remembered, so the next scan tries again. */
  private async list(dir: string, fresh: Set<string>): Promise<Listing | undefined> {
    fresh.add(dir);
    try {
      return this.choose(dir, await this.disk.list(path.join(this.root, dir)));
    } catch {
      return undefined;
    }
  }

  private choose(dir: string, entries: Dirent[]): Listing {
    const out: Listing = { files: [], dirs: [], unread: new Map() };
    // Flutter and React Native keep generated native projects next to the real app.
    const wrapped = entries.some((e) => e.name === 'pubspec.yaml' || e.name === 'package.json');
    for (const e of entries) {
      if (wrapped && e.isDirectory() && /^(android|ios|macos|windows|linux)$/.test(e.name)) continue;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (this.hidden(rel)) continue;
      if (e.isDirectory()) {
        if (!isExcluded(rel) && !SKIP.test(rel + '/')) out.dirs.push(rel);
      } else if (e.isFile()) {
        const ext = extOf(e.name);
        if (MANIFEST.test(e.name) || (LANG_BY_EXT[ext] && !SKIP.test(rel))) out.files.push(rel);
        else if (UNREAD[ext] && !isExcluded(rel)) out.unread.set(UNREAD[ext], (out.unread.get(UNREAD[ext]) ?? 0) + 1);
      }
    }
    return out;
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
