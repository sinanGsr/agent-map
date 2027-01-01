// Asks Git, and only reads: no command here changes a repository. No `vscode`, so it is unit-tested with real ones.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import * as path from 'node:path';
import { isExcluded } from '../model/exclude';
import { parseLog, type Commit } from '../model/gitLog';

const GIT_MS = 15_000;
/** Rows of the small graph. */
const COMMITS = 8;
const MAX_REPOS = 8;
/** Commits counted as ahead or behind. Beyond that the exact number helps nobody. */
const MOST_APART = 200;

export function git(dir: string, ...args: string[]): Promise<Buffer> {
  return new Promise((done, fail) => {
    // No optional locks: Claude may run Git at the same moment, and must not find the repository locked.
    execFile('git', ['--no-optional-locks', '-C', dir, ...args], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: GIT_MS, windowsHide: true },
      (err, stdout) => (err ? fail(err) : done(stdout)));
  });
}

/** The folders that are in a repository. One that is not may hold some: "shop" with "shop/api" and "shop/app". */
export async function repoDirs(dirs: string[]): Promise<string[]> {
  const out = new Set<string>();
  for (const dir of dirs) {
    if (await git(dir, 'rev-parse', '--is-inside-work-tree').then((b) => b.toString().trim() === 'true', () => false)) {
      out.add(dir);
      continue;
    }
    const inside = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const d of inside) if (d.isDirectory() && !isExcluded(d.name) && existsSync(path.join(dir, d.name, '.git'))) out.add(path.join(dir, d.name));
  }
  return [...out].slice(0, MAX_REPOS);
}

/** What is different from the commit, by path relative to the folder. True: the commit has this file. */
export async function different(dir: string, commit: string): Promise<Map<string, boolean>> {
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

const split = (out: Buffer): string[] => out.toString('utf8').split('\0').filter(Boolean);

export interface RepoFacts {
  /** Undefined: no branch is checked out. */
  branch?: string;
  /** Against the branch on the server, as of the last fetch. Undefined: there is none. */
  ahead?: number;
  behind?: number;
  /** Paths relative to the folder. */
  uncommitted: string[];
  commits: Commit[];
}

/** Undefined: no repository, or one without a commit. */
export async function repoFacts(dir: string): Promise<RepoFacts | undefined> {
  const text = (...args: string[]) => git(dir, ...args).then((b) => b.toString('utf8').trim(), () => '');
  const head = await text('rev-parse', '--verify', '--quiet', 'HEAD');
  if (!head) return undefined;
  const [branch, upstream, main] = await Promise.all([
    text('symbolic-ref', '--quiet', 'HEAD'), // not --short: with a tag of the same name that says "heads/main"
    text('rev-parse', '--verify', '--quiet', '@{upstream}'),
    text('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/HEAD'),
  ]);
  // Two settings of the user would change the output: signatures between the files, and a first commit without files.
  // Where the work is, where the server is, and the main branch: together they show how far apart those are.
  const log = (...tips: string[]) => git(dir, '-c', 'log.showRoot=true', 'log', '--no-show-signature', `-n${COMMITS}`, '--date-order', '-z', '--name-only', '--no-renames', '--relative', '--diff-merges=first-parent', '--format=%x1e%H%x1f%P%x1f%D%x1f%ct%x1f%an%x1f%s%x1f', ...new Set(tips.filter(Boolean)), '--');
  const [all, apart, changed] = await Promise.all([
    log(head, upstream, main).then((b) => parseLog(b.toString('utf8'))),
    upstream ? text('rev-list', '--left-right', `-n${MOST_APART}`, `${head}...${upstream}`) : '',
    different(dir, head),
  ]);
  // Far behind the others: then its own history says more.
  const commits = all.some((c) => c.hash === head) ? all : parseLog((await log(head)).toString('utf8'));
  const sides = apart.split('\n').filter(Boolean);
  const mine = new Set(sides.filter((s) => s[0] === '<').map((s) => s.slice(1)));
  return {
    branch: branch.replace(/^refs\/heads\//, '') || undefined,
    ...(upstream ? { ahead: mine.size, behind: sides.length - mine.size } : {}),
    uncommitted: [...changed.keys()],
    commits: commits.map((c) => ({ ...c, ...(c.hash === head ? { head: true } : {}), ...(mine.has(c.hash) ? { unpushed: true } : {}) })),
  };
}
