// What did the last commit have in this file? Only reads, like git.ts. No `vscode`, so it is tested with real repositories.
import { statSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import { git } from './git';

export type Committed =
  | { kind: 'text'; text: string; /** An existing folder, in the repository. */ dir: string; commit: string }
  /** Not in the last commit. */
  | { kind: 'new' }
  | { kind: 'same' }
  /** Or too large to compare. */
  | { kind: 'binary' }
  /** No Git, no commit, ignored, or no such file at all. */
  | { kind: 'none' };

const MOST_BYTES = 2 * 1024 * 1024;

export async function committedText(abs: string): Promise<Committed> {
  try {
    // An editor shows what a link points to, so that is the file to compare. A deleted file keeps its own path.
    return await look(await realpath(abs).catch(() => abs));
  } catch {
    return { kind: 'none' };
  }
}

async function look(abs: string): Promise<Committed> {
  const info = statSync(abs, { throwIfNoEntry: false });
  if (info && !info.isFile()) return { kind: 'none' };
  const dir = existingFolder(abs);
  const rel = path.relative(dir, abs).split(path.sep).join('/');

  // Throws without Git or without a commit. Inside of .git itself the first answer is "false".
  const [inTree, commit] = (await git(dir, 'rev-parse', '--is-inside-work-tree', 'HEAD')).toString().trim().split('\n');
  if (inTree !== 'true') return { kind: 'none' };

  // "./": otherwise a name that begins with "-" or ":" means something else to Git.
  const entry = (await git(dir, 'ls-tree', '-l', '-z', commit, '--', `./${rel}`)).toString();
  if (!entry) {
    if (!info || (await ignored(dir, rel))) return { kind: 'none' };
    return info.size > MOST_BYTES || isBinary(await readFile(abs)) ? { kind: 'binary' } : { kind: 'new' };
  }

  const [mode, , blob, size] = entry.split('\t')[0].split(/ +/);
  if (!mode.startsWith('100')) return { kind: 'none' }; // it was a link, a folder or a submodule
  if (Number(size) > MOST_BYTES || (info && info.size > MOST_BYTES)) return { kind: 'binary' };
  // With the line ends the file has on the disk, which is what `--filters` is for.
  const before = await git(dir, 'cat-file', '--filters', `${commit}:./${rel}`);
  const now = info && (await readFile(abs));
  // Once more: a filter (Git LFS) can make a large file of a small entry.
  if (before.length > MOST_BYTES || isBinary(before) || (now && isBinary(now))) return { kind: 'binary' };
  if (now && (now.equals(before) || (await blobOf(dir, rel)) === blob)) return { kind: 'same' };
  return { kind: 'text', text: before.toString('utf8'), dir, commit };
}

/** The folder of a deleted file may be gone too. */
function existingFolder(abs: string): string {
  let dir = path.dirname(abs);
  while (!statSync(dir, { throwIfNoEntry: false })?.isDirectory() && dir !== path.dirname(dir)) dir = path.dirname(dir);
  return dir;
}

const ignored = (dir: string, rel: string) => git(dir, 'check-ignore', '-q', '--', `./${rel}`).then(() => true, () => false);

/** What Git would commit now: the same, even if the line ends on the disk are not those Git would write. Stores nothing. */
const blobOf = (dir: string, rel: string) => git(dir, 'hash-object', '--', rel).then((b) => b.toString().trim(), () => '');

const isBinary = (bytes: Buffer) => bytes.includes(0);
