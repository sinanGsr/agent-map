// Which files did a command of Claude change, and what was in them before?
// Claude often edits with `sed` or a script instead of its Edit tool, and then nobody reports the change. So we ask
// Git: the commit and the texts that are not committed are noted when the user sends a message, and after a command
// everything is compared with that. Only reads; Git never gets a command that changes the repository.
// No `vscode` here, so it is unit-tested with real repositories.
import { execFile } from 'node:child_process';
import { lstatSync, type Stats } from 'node:fs';
import * as path from 'node:path';
import { mapLimit } from '../flow/walk';
import { isExcluded } from '../model/exclude';
import { stateOf, TEXT_MAX, TOO_LARGE, type FileState } from './changes';

/** More is a switch of branches or a generator. Nobody goes through that list, and Git is the better tool for it. */
export const LIST_MAX = 200;
/** What is kept of files that are not committed yet. */
const KEEP_FILES = 2000;
const KEEP_BYTES = 32 * 1024 * 1024;
const NOT_KEPT: FileState = { kind: 'opaque', why: 'There were too many uncommitted files to remember them all.' };
/** Git's name for "nothing", for a repository without a commit. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const GIT_MS = 15_000;
const AT_ONCE = 4;
/** The clock of the disk may be a little behind ours. */
const MARGIN_MS = 20;

/** From when to when a command ran (see Command in commandSteps.ts). */
export interface Span {
  from: number;
  /** Infinity: it still runs. */
  to: number;
}
export interface Touched {
  abs: string;
  /** Undefined: not known for certain. */
  before: FileState | undefined;
  /** When the file was last written. Undefined: it is gone. */
  at?: number;
}

interface Folder {
  dir: string;
  commit: string;
  /** What was different from the commit already, by relative path. */
  kept: Map<string, FileState>;
}

export class Baseline {
  private constructor(private readonly folders: Folder[], private readonly takenAt: number, private readonly read: (abs: string) => FileState) {}

  /** Folders without Git are left out. */
  static async take(dirs: string[], read: (abs: string) => FileState): Promise<Baseline> {
    const at = Date.now();
    const folders: Folder[] = [];
    const room = { files: KEEP_FILES, bytes: KEEP_BYTES };
    for (const dir of dirs) {
      const folder = await takeFolder(dir, read, room).catch(() => undefined);
      if (folder) folders.push(folder);
    }
    return new Baseline(folders, at, read);
  }

  /** The files written in one of these spans. A number: that many, too many to list. */
  async touched(spans: Span[]): Promise<Touched[] | number> {
    const found = new Map<string, { folder: Folder; rel: string; inCommit: boolean; info?: Stats }>();
    let ignoreChanged = false;
    for (const folder of this.folders) {
      const now = await different(folder.dir, folder.commit).catch(() => undefined);
      if (!now) continue;
      // Committed or put back since then: Git no longer calls these different, but they may be for us.
      for (const rel of folder.kept.keys()) if (!now.has(rel)) now.set(rel, true);
      for (const [rel, inCommit] of now) {
        if (rel.split('/').at(-1) === '.gitignore') ignoreChanged = true;
        const abs = path.join(folder.dir, rel);
        const info = lstat(abs);
        if (!info && folder.kept.get(rel)?.kind === 'missing') continue; // it was gone already
        // ctime, not mtime: `mv` and `cp -p` keep the old mtime.
        if (info && (!info.isFile() || !spans.some((s) => info.ctimeMs >= s.from - MARGIN_MS && info.ctimeMs <= s.to + MARGIN_MS))) continue;
        found.set(abs, { folder, rel, inCommit, info });
      }
    }
    if (found.size > LIST_MAX) return found.size;
    return mapLimit([...found], AT_ONCE, async ([abs, { folder, rel, inCommit, info }]) => {
      const at = info?.ctimeMs;
      const kept = folder.kept.get(rel);
      if (kept) return { abs, before: kept, at };
      if (inCommit) return { abs, before: await committed(folder, rel), at };
      // Was it there all along, and only ignored until now? Taken for new, a discard would throw it away.
      if (ignoreChanged && info && info.birthtimeMs < this.takenAt) return { abs, before: undefined, at };
      return { abs, before: { kind: 'missing' as const }, at };
    });
  }
}

async function takeFolder(dir: string, read: (abs: string) => FileState, room: { files: number; bytes: number }): Promise<Folder> {
  await git(dir, 'rev-parse', '--is-inside-work-tree'); // throws without Git
  const commit = await git(dir, 'rev-parse', '--verify', '--quiet', 'HEAD').then((b) => b.toString().trim(), () => EMPTY_TREE);
  const kept = new Map<string, FileState>();
  for (const rel of (await different(dir, commit)).keys()) {
    const abs = path.join(dir, rel);
    const info = lstat(abs);
    if (info && !info.isFile()) continue;
    if (!info) kept.set(rel, { kind: 'missing' });
    else if (info.size > TEXT_MAX) kept.set(rel, TOO_LARGE);
    else if (room.files <= 0 || room.bytes < info.size) kept.set(rel, NOT_KEPT);
    else {
      kept.set(rel, read(abs));
      room.bytes -= info.size;
      // All extensions share this thread: let them have a turn.
      if (--room.files % 50 === 0) await new Promise((done) => setImmediate(done));
    }
  }
  return { dir, commit, kept };
}

/** What is different from the commit, by path relative to the folder. True: the commit has this file. */
async function different(dir: string, commit: string): Promise<Map<string, boolean>> {
  const [tracked, fresh] = await Promise.all([
    git(dir, 'diff', '--name-status', '--no-renames', '--no-ext-diff', '--ignore-submodules', '--relative', '-z', commit, '--', '.'),
    git(dir, 'ls-files', '--others', '--exclude-standard', '-z', '--', '.'),
  ]);
  const out = new Map<string, boolean>();
  for (const rel of split(fresh)) out.set(rel, false);
  const parts = split(tracked); // status, path, status, path, ...
  for (let i = 0; i + 1 < parts.length; i += 2) out.set(parts[i + 1], parts[i] !== 'A');
  for (const rel of out.keys()) if (rel.endsWith('/') || isExcluded(rel)) out.delete(rel);
  return out;
}

/** With the line ends the file has on the disk, which is what `--filters` is for. */
async function committed(folder: Folder, rel: string): Promise<FileState | undefined> {
  try {
    return stateOf(await git(folder.dir, 'cat-file', '--filters', `${folder.commit}:./${rel}`));
  } catch {
    return undefined;
  }
}

const split = (out: Buffer): string[] => out.toString('utf8').split('\0').filter(Boolean);

function lstat(abs: string): Stats | undefined {
  return lstatSync(abs, { throwIfNoEntry: false });
}

function git(dir: string, ...args: string[]): Promise<Buffer> {
  return new Promise((done, fail) => {
    // No optional locks: Claude may run Git at the same moment, and must not find the repository locked.
    execFile('git', ['--no-optional-locks', '-C', dir, ...args], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: GIT_MS, windowsHide: true },
      (err, stdout) => (err ? fail(err) : done(stdout)));
  });
}
