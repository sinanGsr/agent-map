// Which column each commit of the small Git graph gets, and the lines between them. Pure, unit-tested.
interface Node {
  hash: string;
  parents: string[];
}
export interface Lane {
  /** Column of the dot. */
  at: number;
  /** Lines in this row: from a column at its upper edge (`in`) or its dot, to a column at its lower edge or its dot. */
  lines: { from: number; to: number; half: 'top' | 'bottom' }[];
}

/** Commits newest first, as `git log` gives them. */
export function lanesOf(commits: Node[]): Lane[] {
  /** Per column the commit it leads to. */
  let open: (string | undefined)[] = [];
  return commits.map(({ hash, parents }) => {
    const before = [...open];
    let at = open.indexOf(hash);
    if (at < 0) at = free(open);
    const lines: Lane['lines'] = [];
    before.forEach((h, i) => h && lines.push({ from: i, to: h === hash ? at : i, half: 'top' }));
    // Every column that led here ends here.
    open = open.map((h) => (h === hash ? undefined : h));
    parents.forEach((p, i) => {
      // The first parent goes straight on, also when another column leads there already: they meet at that commit.
      let to = i === 0 ? at : open.indexOf(p);
      if (to < 0) to = free(open, at);
      open[to] = p;
      lines.push({ from: at, to, half: 'bottom' });
    });
    open.forEach((h, i) => h && before[i] === h && lines.push({ from: i, to: i, half: 'bottom' }));
    while (open.length && !open[open.length - 1]) open.pop();
    return { at, lines: lines.filter((l, i) => lines.findIndex((o) => o.from === l.from && o.to === l.to && o.half === l.half) === i) };
  });
}

/** The first column nobody uses. */
function free(open: (string | undefined)[], not = -1): number {
  let i = 0;
  while (open[i] || i === not) i++;
  return i;
}
