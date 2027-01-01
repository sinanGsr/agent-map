// Which files did a command of Claude change, and what was in them before?
// Claude often edits with `sed` or a script instead of its Edit tool, and then nobody reports the change. So we ask
// Git: the commit and the texts that are not committed are noted when the user sends a message, and after a command
// everything is compared with that. Only reads; Git never gets a command that changes the repository.
// No `vscode` here, so it is unit-tested with real repositories.
import { lstatSync, type Stats } from 'node:fs';
import * as path from 'node:path';
import { mapLimit } from '../flow/walk';
import { different, git, repoDirs } from '../sources/git';
import { stateOf, TEXT_MAX, TOO_LARGE, type FileState } from './changes';

/** More is a switch of branches or a generator. Nobody goes through that list, and Git is the better tool for it. */
export const LIST_MAX = 200;
/** What is kept of files that are not committed yet. */
const KEEP_FILES = 2000;
const KEEP_BYTES = 32 * 1024 * 1024;
const NOT_KEPT: FileState = { kind: 'opaque', why: 'There were too many uncommitted files to remember them all.' };
const LINK: FileState = { kind: 'opaque', why: 'It was a symbolic link.' };
/** Git's name for "nothing", for a repository without a commit. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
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

  /** Folders without Git are left out, but not the repositories right inside of them. */
  static async take(dirs: string[], read: (abs: string) => FileState): Promise<Baseline> {
    const at = Date.now();
    const folders: Folder[] = [];
    const room = { files: KEEP_FILES, bytes: KEEP_BYTES };
    for (const dir of await repoDirs(dirs)) {
      const folder = await takeFolder(dir, read, room).catch(() => undefined);
      if (folder) folders.push(folder);
    }
    return new Baseline(folders, at, read);
  }

  /** The files written in one of these spans. A number: that many, too many to list. */
  async touched(spans: Span[]): Promise<Touched[] | number> {
    const found = new Map<string, { folder: Folder; rel: string; inCommit: boolean; info?: Stats }>();
    /** Files we know under a name that is still there, by file. See `sameFile`. */
    const known = new Map<string, { rel: string; inCommit: boolean }>();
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
        if (info && (inCommit || folder.kept.has(rel))) known.set(sameFile(abs, info), { rel, inCommit });
        if (!info && folder.kept.get(rel)?.kind === 'missing') continue; // it was gone already
        // ctime, not mtime: `mv` and `cp -p` keep the old mtime.
        if (info && (!info.isFile() || !spans.some((s) => info.ctimeMs >= s.from - MARGIN_MS && info.ctimeMs <= s.to + MARGIN_MS))) continue;
        found.set(abs, { folder, rel, inCommit, info });
      }
    }
    if (found.size > LIST_MAX) return found.size;
    const beforeOf = async (folder: Folder, rel: string, inCommit: boolean) => folder.kept.get(rel) ?? (inCommit ? await committed(folder, rel) : undefined);
    const gone = [...found.values()].filter((f) => !f.info);
    /** Read once, and only when something may have been moved. */
    let goneTexts: Promise<(FileState | undefined)[]> | undefined;
    return mapLimit([...found], AT_ONCE, async ([abs, { folder, rel, inCommit, info }]): Promise<Touched> => {
      const at = info?.ctimeMs;
      if (inCommit || folder.kept.has(rel)) return { abs, before: await beforeOf(folder, rel, inCommit), at };
      // "users.ts" is now "Users.ts". Taken for new, a discard would throw the only file away.
      const other = info && known.get(sameFile(abs, info));
      if (other) return { abs, before: await beforeOf(folder, other.rel, other.inCommit), at };
      // Older than the message, so it was there all along: ignored until now, or moved here from where Git does not
      // look. A discard would throw the only copy away, unless it is the one that is missing in another place.
      if (info?.birthtimeMs && info.birthtimeMs < this.takenAt) {
        const now = this.read(abs);
        goneTexts ??= mapLimit(gone, AT_ONCE, (f) => beforeOf(f.folder, f.rel, f.inCommit));
        const moved = (await goneTexts).some((text) => sameText(text, now));
        if (ignoreChanged || !moved) return { abs, before: undefined, at };
      }
      return { abs, before: { kind: 'missing' }, at };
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
    if (info?.isSymbolicLink()) kept.set(rel, LINK);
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

/** With the line ends the file has on the disk, which is what `--filters` is for. */
async function committed(folder: Folder, rel: string): Promise<FileState | undefined> {
  try {
    const mode = (await git(folder.dir, 'ls-tree', '-z', folder.commit, '--', rel)).toString().slice(0, 6);
    if (mode === '120000') return LINK; // its text is the path it points to
    const state = stateOf(await git(folder.dir, 'cat-file', '--filters', `${folder.commit}:./${rel}`));
    return state.kind === 'text' ? { ...state, runs: mode === '100755' } : state;
  } catch {
    return undefined;
  }
}

/** The same for two spellings of one name, on a disk that takes them for the same. */
const sameFile = (abs: string, info: Stats): string => `${info.dev} ${info.ino} ${abs.toLowerCase()}`;
const sameText = (a: FileState | undefined, b: FileState): boolean => a?.kind === 'text' && b.kind === 'text' && a.text === b.text;

function lstat(abs: string): Stats | undefined {
  return lstatSync(abs, { throwIfNoEntry: false });
}
