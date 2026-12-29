// "@file" mentions: finding files by a few typed letters, and writing the mention. Pure.

/** The form Claude Code understands. A path with spaces needs quotes. */
export function mention(path: string, lines?: { from: number; to: number }): string {
  const text = path + (lines ? `#L${lines.from}-${lines.to}` : '');
  return /\s/.test(text) ? `@"${text}"` : `@${text}`;
}

/** Best matches first: name starts with the query, name contains it, path contains it, letters in order. */
export function searchFiles(paths: Iterable<string>, query: string, max = 12): string[] {
  const q = query.toLowerCase();
  const found: { path: string; rank: number }[] = [];
  for (const path of paths) {
    const rank = rankOf(path.toLowerCase(), q);
    if (rank < 4) found.push({ path, rank });
  }
  return found
    .sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || (a.path < b.path ? -1 : 1))
    .slice(0, max)
    .map((f) => f.path);
}

function rankOf(path: string, q: string): number {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (name.startsWith(q)) return 0;
  if (name.includes(q)) return 1;
  if (path.includes(q)) return 2;
  let at = -1;
  for (const c of q) if ((at = path.indexOf(c, at + 1)) < 0) return 4;
  return 3;
}
