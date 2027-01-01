// The small Git graph in the corner of the map: branch, how far it is from the server, and the last commits.
// Not a Git client: what it adds is which screens, routes and tables a commit is about. One click shows them.
import type { GitRepo } from '../../src/shared/flow';
import { icon } from './chatIcons';
import { fill, h } from './dom';
import { lanesOf, type Lane } from './gitLanes';

/** `hash` is empty for what is not committed yet. */
export interface ShownCommit {
  repo: string;
  hash: string;
  title: string;
  files: string[];
  /** Including those that were too many to send, or in no folder of the map. */
  fileCount: number;
}

export interface GitHost {
  /** Show on the map what these files are about; null: no more. */
  show(c: ShownCommit | null): void;
  open: boolean;
  saveOpen(open: boolean): void;
}

const [ROW, STEP, DOT] = [24, 11, 3.5];
/** More branches side by side than this leave no room for the words. */
const MAX_LANES = 4;
const x = (lane: number) => 9 + Math.min(lane, MAX_LANES - 1) * STEP;

export function createGit(host: GitHost) {
  let repos: GitRepo[] = [];
  let name = '';
  let open = host.open;
  let shown: ShownCommit | null = null;

  const head = h('button', { class: 'githead', 'aria-controls': 'gitlist', onclick: () => {
    open = !open;
    host.saveOpen(open);
    draw();
  } });
  const list = h('div', { id: 'gitlist' });
  const el = h('div', { id: 'git', hidden: true, role: 'group', 'aria-label': 'Git' }, head, list);

  const current = () => repos.find((r) => r.name === name) ?? repos[0];
  const unsaved = (r: GitRepo): ShownCommit => ({ repo: r.name, hash: '', title: 'Not committed yet', files: r.uncommitted, fileCount: r.changed });

  function update(next: GitRepo[]): void {
    repos = next;
    // What is not committed changes while it is on show.
    const r = shown && repos.find((x) => x.name === shown!.repo);
    if (shown?.hash === '' && r && r.uncommitted.join() !== shown.files.join()) pick(r.changed ? unsaved(r) : null);
    draw();
  }

  function pick(c: ShownCommit | null): void {
    shown = c;
    host.show(c);
    draw();
  }

  function draw(): void {
    const r = current();
    el.hidden = !r;
    if (!r) return;
    const focused = el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
    el.classList.toggle('open', open);
    list.hidden = !open;
    const apart = [r.ahead && `${r.ahead} not pushed`, r.behind && `${r.behind} to pull (as of the last fetch)`, r.changed && `${files(r.changed)} not committed`].filter(Boolean).join(', ');
    head.setAttribute('aria-expanded', String(open));
    head.title = `${r.name}, ${r.branch ? `branch ${r.branch}` : 'no branch'}${apart ? `: ${apart}` : ''}. Click to ${open ? 'hide' : 'show'} the last commits`;
    fill(head, icon('branch'), h('b', {}, r.branch ?? 'no branch'),
      !!r.ahead && h('span', {}, `↑${r.ahead}`), !!r.behind && h('span', {}, `↓${r.behind}`), r.changed > 0 && h('small', {}, `${r.changed} changed`));
    if (!open) return;

    const lanes = lanesOf(r.commits);
    const width = x(Math.max(0, ...lanes.flatMap((l) => [l.at, ...l.lines.map((n) => Math.max(n.from, n.to))]))) + 9;
    const row = (c: ShownCommit, graph: SVGElement, title: string, ...words: (Node | string | false)[]) => {
      const on = !!shown && shown.repo === c.repo && shown.hash === c.hash;
      return h('button', { class: `gitrow${on ? ' on' : ''}`, 'data-key': c.hash || 'new', 'aria-pressed': String(on), title, onclick: () => pick(on ? null : c) }, graph, ...words);
    };
    fill(list,
      repos.length > 1 && h('div', { class: 'gitrepos' }, ...repos.map((o) => h('button', { class: o === r ? 'on' : '', 'data-key': `repo ${o.name}`, 'aria-pressed': String(o === r), onclick: () => { name = o.name; draw(); } }, o.name))),
      r.changed > 0 && row(unsaved(r), dots(width, null, false), 'Show on the map what is not committed yet', h('span', { class: 'subject' }, 'Not committed yet'), h('small', {}, files(r.changed))),
      ...r.commits.map((c, i) => row({ repo: r.name, hash: c.hash, title: c.subject, files: c.files, fileCount: c.fileCount }, dots(width, lanes[i], !!c.unpushed, c.head),
        `${c.subject}\n${c.author}, ${new Date(c.time * 1000).toLocaleString()}\n${files(c.fileCount)}${c.unpushed ? ', not pushed yet' : ''}. Click to show them on the map`,
        c.refs.length > 0 && h('span', { class: 'ref' }, c.refs.find((x) => x === r.branch) ?? c.refs[0]),
        h('span', { class: 'subject' }, c.subject), h('small', {}, ago(c.time)))));
    if (focused) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
  }

  return {
    el, update,
    /** Something else is on the map now. */
    forget(): void {
      if (!shown) return;
      shown = null;
      draw();
    },
  };
}

const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

/** One row of the graph. `lane` null: what is not committed, above everything. */
function dots(width: number, lane: Lane | null, hollow: boolean, head = false): SVGElement {
  const make = (tag: string, attrs: Record<string, string | number>) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  };
  const mid = ROW / 2;
  const svg = make('svg', { width, height: ROW, 'aria-hidden': 'true' });
  for (const { from, to, half } of lane?.lines ?? []) {
    const [y1, y2] = half === 'top' ? [0, mid] : [mid, ROW];
    const [a, b] = [x(from), x(to)];
    svg.append(make('path', { class: `lane l${Math.max(from, to) % 3}`, d: a === b ? `M${a} ${y1}V${y2}` : `M${a} ${y1}C${a} ${(y1 + y2) / 2} ${b} ${(y1 + y2) / 2} ${b} ${y2}` }));
  }
  svg.append(make('circle', { class: `dot l${(lane?.at ?? 0) % 3}${!lane ? ' new' : hollow ? ' hollow' : ''}`, cx: x(lane?.at ?? 0), cy: mid, r: head ? DOT + 1 : DOT }));
  return svg;
}

/** "3 h", "2 d". The exact time is in the title. */
export function ago(time: number, now = Date.now() / 1000): string {
  const s = Math.max(0, now - time);
  const [n, unit] = s < 3600 ? [s / 60, 'min'] : s < 86_400 ? [s / 3600, 'h'] : s < 86_400 * 60 ? [s / 86_400, 'd'] : s < 86_400 * 365 ? [s / (86_400 * 30), 'mo'] : [s / (86_400 * 365), 'y'];
  return s < 60 ? 'now' : `${Math.floor(n)} ${unit}`;
}
