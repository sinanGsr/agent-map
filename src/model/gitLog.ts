// Reads the output of `git log` (see repoFacts in sources/git.ts). Pure, unit-tested.
export interface Commit {
  hash: string;
  parents: string[];
  /** Branches and tags that point at it, as Git writes them. */
  refs: string[];
  /** Seconds since 1970. */
  time: number;
  author: string;
  subject: string;
  /** Paths relative to the folder. */
  files: string[];
  head?: boolean;
  /** Not on the server yet. */
  unpushed?: boolean;
}

/** Commits start with \x1e, their fields end with \x1f, and the files behind them with a NUL. */
export function parseLog(out: string): Commit[] {
  return out.split('\x1e').slice(1).flatMap((part) => {
    const [hash, parents, refs, time, author, subject, files = ''] = part.split('\x1f');
    if (subject === undefined) return [];
    return [{
      hash, subject, author, time: Number(time),
      parents: parents.split(' ').filter(Boolean),
      refs: refs.split(', ').map((r) => r.replace(/^HEAD -> /, '')).filter((r) => r && r !== 'HEAD' && !r.endsWith('/HEAD')),
      files: files.split('\0').map((f) => f.replace(/^\n/, '')).filter(Boolean),
    }];
  });
}
