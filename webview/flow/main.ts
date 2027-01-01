// The flow map webview: state, drawing and input. Cards are plain DOM (crisp text, VS Code theming,
// keyboard access), lines are one SVG behind them. Nothing runs while nothing changes.
import type { FlowEdge, FlowFromWebview, FlowGraph, FlowNode, FlowToWebview, Lane } from '../../src/shared/flow';
import type { LostCall } from '../../src/model/lostCalls';
import type { ChangedFile } from '../../src/shared/chat';
import type { FileState } from '../../src/shared/messages';
import { activityUpTo } from '../replay';
import { createAgent } from './agent';
import type { MapStep } from './agentQueue';
import { nodesTouched, sharedBy } from './agentTarget';
import { asStep } from './agentTrail';
import { createBigMap } from './bigMap';
import { cardMenu } from './cardMenu';
import { icon } from './chatIcons';
import { createChat, type ChatSaved } from './chat';
import { closeUpOf, type CloseUp } from './closeup';
import { closeBody, closeSize } from './closeupCards';
import { arrive, fadeIn, onScreen, sameCloseUp } from './closeupMotion';
import { fill, h, refill, type Child } from './dom';
import { createGit, type ShownCommit } from './git';
import { otherMethod, screensOf, strip } from './hints';
import { affected, impactOf, nodesOfFile, type Impact } from './impact';
import { preview, thumbnail } from './preview';
import { createPromptSteps } from './promptSteps';
import { createReview } from './review';
import { search as searchCards } from './search';
import { curves, FOLD_ABOVE, layout, mainLines, pathThrough, SHOWN_COLUMNS, subgraph, type Box, type Card, type Curve, type Scene } from './layout';
import { sameDrawing, sameNode, samePlaces } from './sameDrawing';
import { BIG_ABOVE, isBig, lineStyle, type Level } from './visible';

/** Part of the map being looked at: node ids and a name for the breadcrumb. */
interface Focus {
  seeds: string[];
  title: string;
  /** Show just these nodes, without following their links. */
  only?: boolean;
}
interface Saved {
  focus?: Focus | null;
  all?: boolean;
  nav?: boolean;
  /** Draw every line even when zoomed out. */
  lines?: boolean;
  chat?: ChatSaved;
  /** The map moves along with the AI agent. */
  follow?: boolean;
  /** The Git graph is unfolded. */
  git?: boolean;
}
declare function acquireVsCodeApi(): { postMessage(m: FlowFromWebview): void; getState(): Saved | undefined; setState(s: Saved): void };

const vscode = acquireVsCodeApi();
const MANY_CALLS = 60;
const LANE_NAME: Record<Lane, string> = { db: 'Database', be: 'Backend', fe: 'Frontend' };
const STATE_RANK: Record<FileState, number> = { read: 0, edited: 1, created: 2, deleted: 3 };

const svg = (tag: string, attrs: Record<string, string | number>) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};

// ---------- page ----------

const crumbs = h('nav', { id: 'crumbs', 'aria-label': 'Position on the map' });
const search = h('input', { id: 'search', type: 'search', placeholder: 'Find a screen, button, route… ( / )', 'aria-label': 'Find a screen, route or table' });
const results = h('div', { id: 'results', hidden: true });
const allBtn = h('button', { onclick: () => toggleAll() }, 'Show everything');
const navBtn = h('button', { title: 'Arrows between screens', onclick: () => { showNav = !showNav; save(); render(false); } }, 'Screen arrows');
const linesBtn = h('button', { onclick: () => { allLines = !allLines; save(); lineDetail(); apply(); } }, 'All arrows');
const aiBtn = h('button', { onclick: () => vscode.postMessage({ type: 'connectAi' }) }, 'Find missing links');
const view = h('main', { id: 'view' });
const world = h('div', { id: 'world' });
const player = h('div', { id: 'player' });
const details = h('aside', { id: 'details', hidden: true, 'aria-label': 'Details' });
/** While the close-up is on: what it shows, and the way back. */
const closeWhat = h('span', { class: 'what' });
const closeBar = h('div', { id: 'closebar', hidden: true }, closeWhat, h('button', { title: 'Back to the whole map until this work is done (Esc)', onclick: () => leaveCloseUp() }, 'Show whole map'));
const status = h('footer', { id: 'status', role: 'status' });
const nothing = h('div', { id: 'nothing', hidden: true });
const SHORTCUTS: [string, string][] = [
  ['Click', 'light up everything a card is connected to'], ['Double-click', 'show only that flow'], ['Drag, scroll', 'move the map'],
  ['Pinch, + and −', 'zoom'], ['/', 'search'], ['Space', 'replay what Claude did'], ['F', 'fit the map'], ['Esc', 'go back'], ['R', 'reset the view'],
  ['Right-click', 'hide a file or folder'], ['Top left', 'the last commits: click one to see its cards'], ['Status bar', 'what a prompt may break, with a box to tick for each screen you tested'],
];
const help = h('div', { id: 'help', hidden: true },
  h('p', {}, 'Arrows point the way data moves: down is read, up is written. Dashed cards are calls whose backend code was not found.'),
  h('dl', {}, ...SHORTCUTS.flatMap(([key, what]) => [h('dt', {}, key), h('dd', {}, what)])));
const helpBtn = h('button', { title: 'How to read and use the map (?)', 'aria-label': 'Help', 'aria-expanded': 'false', onclick: () => toggleHelp() }, '?');
function toggleHelp(open = help.hidden): void {
  help.hidden = !open;
  helpBtn.setAttribute('aria-expanded', String(open));
}
const lines = svg('svg', { id: 'lines' }) as SVGSVGElement;
const mainGroup = svg('g', { class: 'mains' });
const detailGroup = svg('g', { class: 'details' });
/** Lit lines get a layer of their own: their moving dashes must not repaint the thousand lines behind them. */
const litLines = svg('svg', { id: 'lit' }) as SVGSVGElement;
view.append(world, nothing, closeBar, player, help, h('div', { id: 'zoom' },
  h('button', { title: 'Zoom out', 'aria-label': 'Zoom out', onclick: () => zoomBy(1 / 1.3) }, '−'),
  h('button', { title: 'Zoom in', 'aria-label': 'Zoom in', onclick: () => zoomBy(1.3) }, '+'),
  h('button', { title: 'Back to the first view (R)', onclick: () => reset() }, 'Reset view'), helpBtn));
const chat = createChat({
  post: (m) => vscode.postMessage(m),
  open: (file) => vscode.postMessage({ type: 'open', file, line: 1 }),
  review: (id) => review.open(id),
  reach: (file) => (graph ? screensOf(graph, file) : 0),
  showReach: (file) => {
    review.close();
    showImpact({ kind: 'file', file });
  },
  saved: vscode.getState()?.chat ?? {},
  save: (state) => vscode.setState({ ...vscode.getState(), chat: state }),
});
/** Files Claude changed that wait for keep or discard. */
let changed: ChangedFile[] = [];
let working = false;
const review = createReview({
  show(id) {
    // The map stays as it is underneath, but nobody sees it: do not paint it, and keep the Tab key out.
    view.classList.toggle('covered', !!id);
    chat.showing(id);
    vscode.postMessage({ type: 'chatChangeShow', id });
  },
  keep: (ids) => vscode.postMessage({ type: 'chatChangeKeep', ids }),
  discard: (ids) => vscode.postMessage({ type: 'chatChangeDiscard', ids }),
  open: (file, line) => vscode.postMessage({ type: 'open', file, line }),
});
// Beside the map, not in it: the map takes every wheel and drag for itself.
review.el.style.gridArea = '2 / 1';
document.getElementById('app')!.append(
  h('header', { id: 'bar' }, crumbs, h('div', { id: 'find' }, search, results), allBtn, linesBtn, navBtn,
    h('button', { onclick: () => vscode.postMessage({ type: 'linkFolder' }), title: 'Backend or frontend in another folder? Add it to the map' }, 'Add folder'), aiBtn, chat.opener),
  view, review.el, details, status, chat.el, chat.drop,
);

// ---------- state ----------

const saved = vscode.getState() ?? {};
let graph: FlowGraph | null = null;
let aiLinks = 0;
let focus: Focus | null = saved.focus ?? null;
let showAll = saved.all ?? false;
/** Until the user chooses: not where screens and an API are all there is, because there the calls matter. */
let showNav = saved.nav ?? true;
let allLines = saved.lines ?? false;
let selected: string | null = null;
let activity: Extract<FlowToWebview, { type: 'activity' }> = { type: 'activity', label: null, running: false, files: {}, latest: null, trail: [] };
/** Replay: number of steps shown. null = live, everything so far. */
let replayAt: number | null = null;
let playTimer: number | undefined;
/** The question being answered: what depends on this node, this file, or everything the agent changed? */
type ImpactOf = { kind: 'node'; id: string } | { kind: 'file'; file: string } | { kind: 'changes' } | { kind: 'commit'; commit: ShownCommit } | { kind: 'lost' };
let impactFor: ImpactOf | null = null;
let impact: Impact | null = null;
/** While Claude changes code: only the cards it is about, large (closeup.ts). Everything else about the map stays as it was. */
let closeup: CloseUp | null = null;
/** The edits it is made of. Kept apart: a file may get its card only with the next scan. */
let closeWork: MapStep[] = [];
/** Where the user had put the map before (null: nowhere, it was as fitted). */
let mapBefore: { camera: typeof camera | null; w: number; h: number } | null = null;
/** Tables changed in this prompt. The recording knows only files, and those give a table no color. */
let tableStates = new Map<string, FileState>();
/** Calls that matched a route before Claude's work, and match none now. */
let lost: LostCall[] = [];
/** Screens the user has tested since their code last changed. The host decides, as it knows the files. */
let tested = new Set<string>();
/** Files that differ from the last commit: only these can be compared with it. */
let uncommitted = new Set<string>();
let busy: string | null = null;
let failed = false;

let scene: Scene | null = null;
let shown: FlowGraph | null = null;
let drawn: { curve: Curve; path: SVGElement }[] = [];
/** Only what is in the page: on a big map that is what can be seen (bigMap.ts). Ask `cardsById` whether a card exists. */
const cardEls = new Map<string, HTMLElement>();
const boxEls = new Map<string, HTMLElement>();
let cardsById = new Map<string, Card>();
/** Size of the map area the scene was laid out for. */
let laidOutFor = { w: 0, h: 0 };
/** Marks on the cards, kept apart from the elements: a card may be built long after it was marked. */
interface Marks {
  state?: FileState;
  now?: boolean;
  impact?: 'source' | 'hit';
  badge?: string;
}
let marks = new Map<string, Marks>();
/** The lit path, and the card it was asked for ('' for an impact). */
let litPath: { path: Set<string>; context: Set<string>; id: string } | null = null;
/** Filled per graph and per scene: these are looked up thousands of times in one drawing. */
let nodesById = new Map<string, FlowNode>();
let cardsByNode = new Map<string, Card>();
let camera = { x: 0, y: 0, z: 1 };
/** Zoom at which the whole map fits. */
let fitZoom = 1;
/** Whether this scene has a simplified set of lines at all. */
let hasMain = false;

const save = () => vscode.setState({ ...vscode.getState(), focus, all: showAll, nav: showNav, lines: allLines });
const agent = createAgent({
  view,
  graph: () => graph,
  scene: () => scene,
  nodeOf: (id) => nodeOf(id),
  cardOf: (id) => cardOf(id),
  cardEl: (id) => big.element(id),
  camera: () => camera,
  setCamera: (c) => { camera = c; move(false); },
  closeUp: showWork,
  closeUpOn: () => !!closeup,
  fileCard: (file) => closeup?.files.find((n) => n.file === file)?.id,
  live: () => { pause(); replayAt = null; drawActivity(); },
  follow: saved.follow ?? true,
  saveFollow: (follow) => vscode.setState({ ...vscode.getState(), follow }),
});
view.append(...agent.layers);
const git = createGit({
  show: (commit) => showImpact(commit && { kind: 'commit', commit }),
  open: saved.git ?? false,
  saveOpen: (open) => vscode.setState({ ...vscode.getState(), git: open }),
});
// First, so that the Tab key gets to it before the cards.
view.prepend(git.el);
const big = createBigMap({
  view, cardEls, boxEls, buildCard, buildBox,
  afterCards: () => world.querySelector(':scope > h2')!,
  afterBoxes: () => big.layer,
  camera: () => camera,
  look: (id) => ({ ...marks.get(id), lit: isLitCard(id) }),
  dimmed: () => !!litPath,
  isLit,
  drawLit,
  pinned,
  simple,
  titles: () => inv,
  curves: () => curves(scene!),
  mainCurves: () => mainLines(scene!) ?? [],
});
/** In the close-up also the files that have a card only there. */
const nodesNow = () => new Map([...graph!.nodes, ...(closeup?.files ?? [])].map((n) => [n.id, n]));
const nodeOf = (id: string) => nodesById.get(id);
/** The card a node is drawn on: its own, or the box it is folded into. */
const cardOf = (id: string) => cardsByNode.get(id);
const nameOf = (n: FlowNode) => `${n.method ? `${n.method} ` : ''}${n.label}`;
const fileName = (key: string) => key.split('/').pop()!;

// ---------- drawing ----------

let renderTimer: number | undefined;
/** Laying out thousands of cards takes a moment. Say so first, or the click seems to do nothing. */
function renderSoon(): void {
  if (!graph || !showAll || focus || graph.nodes.length <= BIG_ABOVE) return render(true);
  clearTimeout(renderTimer);
  fill(status, 'Drawing everything…');
  requestAnimationFrame(() => (renderTimer = window.setTimeout(() => render(true))));
}

/** `at`: with `refit`, put the map there instead of fitting it. */
function render(refit: boolean, at?: typeof camera | null): void {
  if (!graph) return;
  clearTimeout(renderTimer);
  drawNothing();
  view.classList.toggle('closeup', !!closeup);
  view.classList.toggle('api', !!graph.api);
  nodesById = nodesNow();
  if (focus) {
    const ids = new Set(graph.nodes.map((n) => n.id));
    const seeds = focus.seeds.filter((s) => ids.has(s));
    if (seeds.length) focus = { ...focus, seeds };
    else focus = null; // its code is gone
  }
  shown = closeup ? exactly({ ...graph, nodes: [...graph.nodes, ...closeup.files], edges: [...graph.edges, ...closeup.uses] }, closeup.ids) : !focus ? graph : focus.only ? exactly(graph, focus.seeds) : subgraph(graph, focus.seeds);
  const fold = !closeup && !showAll && shown.nodes.length > FOLD_ABOVE;
  // Between whole boxes, screen links say little and cover everything.
  if (!showNav || fold) shown = { ...shown, edges: shown.edges.filter((e) => e.kind !== 'nav') };
  laidOutFor = { w: view.clientWidth, h: view.clientHeight };
  scene = layout(shown, { fold, merge: !focus && !closeup, keepEmpty: !focus && !closeup, leaveOut: graph.api && ['db'], view: laidOutFor, size: closeup ? (n) => closeSize(n, closeup!.edits.get(n.id)) : undefined });
  const before = cardsById;
  cardsById = new Map(scene.cards.map((c) => [c.id, c]));
  const isLarge = !fold && isBig(scene.cards.length, scene.links.length);

  cardsByNode = new Map(scene.cards.flatMap((c) => [c.id, ...(c.members ?? []).map((n) => n.id)].map((id) => [id, c] as const)));

  // The same big map after an edit: cards that did not change stay, so nothing blinks while Claude works.
  const same = big.on && isLarge && !refit;
  big.close(same);
  const kept: HTMLElement[] = [];
  // Every card of a small map is built anew. Only for the keyboard: after a click nobody misses the focus.
  const focused = [...cardEls].find(([, el]) => el === document.activeElement && el.matches(':focus-visible'))?.[0];
  // In the order of the new map, for the Tab key.
  if (same) for (const c of scene.cards) {
    const el = cardEls.get(c.id);
    if (!el || !sameNode(before.get(c.id)!.node!, c.node!)) cardEls.delete(c.id);
    else {
      place(el, c);
      kept.push(el);
    }
  }
  for (const id of cardEls.keys()) if (!same || !cardsById.has(id)) cardEls.delete(id);
  boxEls.clear();
  world.replaceChildren(...(isLarge ? [big.layer] : []), lines, litLines, ...kept);
  const first = world.firstChild;
  for (const el of [lines, litLines]) {
    el.setAttribute('width', String(scene.w));
    el.setAttribute('height', String(scene.h + 60));
  }

  for (const b of scene.bands) {
    const el = h('section', { class: `band ${b.lane}` });
    if (b.empty) el.append(emptyHint(b.lane));
    place(el, b);
    world.insertBefore(el, first);
  }
  if (!fold && !isLarge) for (const b of scene.boxes) world.insertBefore(buildBox(b), lines);
  if (!isLarge) {
    for (const c of scene.cards) {
      const el = buildCard(c);
      cardEls.set(c.id, el);
      world.append(el);
    }
  }
  for (const b of scene.bands) {
    // After the lines, so that no line crosses the name.
    const name = h('h2', { class: b.lane }, ...bandName(b.lane));
    Object.assign(name.style, { left: `${b.x + 18}px`, top: `${b.y}px` });
    world.append(name);
  }
  sizeTitles();
  drawLines(isLarge);
  if (impactFor) impact = computeImpact();
  // The card it was about is gone. An open question without an answer would keep the close-up away.
  if (!impact && impactFor?.kind === 'node') impactFor = null;
  litPath = null; // of the map before; found again below
  drawActivity();
  if (selected && !cardsById.has(selected)) selected = null;
  highlight(selected);
  drawDetails();
  drawBar(fold);
  if (refit) fit(at);
  if (isLarge) big.open(scene);
  if (focused && cardsById.has(focused)) big.element(focused)?.focus({ preventScroll: true });
  agent.rendered(refit);
}

function buildBox(b: Box): HTMLElement {
  const api = b.members.every((n) => n.kind === 'api');
  const el = h('div', { class: `box ${b.lane}${b.members.every((n) => n.kind === 'missing') ? ' missing' : api ? ' service' : ''}` },
    h('button', { class: 'boxhead', title: `Show only ${b.title}`, style: `--inv:${inv}`, onclick: () => setFocus({ seeds: b.members.map((n) => n.id), title: b.title }) }, api && icon('cloud'), b.title, h('small', {}, String(b.members.length))));
  place(el, b);
  return el;
}

function buildCard(c: Card): HTMLElement {
  const el = c.node ? nodeCard(c.node) : foldedCard(c);
  place(el, c);
  // VS Code reads this on a right-click and shows the entries of package.json that fit.
  el.dataset.vscodeContext = JSON.stringify(cardMenu(c.node, c.members));
  el.addEventListener('mouseenter', (e) => {
    // The map slid under a resting pointer: nobody pointed at this card.
    if (e.clientX !== slid?.x || e.clientY !== slid.y) hover(c.id);
  });
  el.addEventListener('mouseleave', () => hover(null));
  dress(el, c.id);
  return el;
}

/** Everything a card shows besides its content. */
function dress(el: HTMLElement, id: string): void {
  const m = marks.get(id);
  set(el, 'state', m?.state);
  set(el, 'impact', m?.impact);
  set(el, 'badge', m?.badge);
  el.classList.toggle('now', !!m?.now);
  el.classList.toggle('lit', isLitCard(id));
  el.classList.toggle('selected', id === selected);
}

/** Cards that must be there at any zoom: the ones being looked at or worked on. */
function pinned(): string[] {
  const out = selected ? [selected] : [];
  for (const [id, m] of marks) {
    if (m.now || m.impact === 'source') out.unshift(id);
    else if (out.length < 40) out.push(id);
  }
  return out;
}

function exactly(g: FlowGraph, ids: string[]): FlowGraph {
  const keep = new Set(ids);
  return { ...g, nodes: g.nodes.filter((n) => keep.has(n.id)), edges: g.edges.filter((e) => keep.has(e.from) && keep.has(e.to)) };
}

function place(el: HTMLElement, r: { x: number; y: number; w: number; h: number }): void {
  Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
}

function button(cls: string, label: string, act: () => void, ...children: Child[]): HTMLElement {
  const el = h('div', { class: cls, role: 'button', tabindex: 0, 'aria-label': label }, ...children);
  el.addEventListener('click', act);
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    act();
  });
  return el;
}

function nodeCard(n: FlowNode): HTMLElement {
  const title = `${n.method ? n.method + ' ' : ''}${n.label}${n.sub ? `\n${n.sub}` : ''}`;
  const edit = closeup?.edits.get(n.id);
  const body: Child[] =
    edit && n.lane !== 'fe'
      ? closeBody(n, edit)
      : n.lane === 'fe'
      ? [h('b', {}, n.label), h('small', {}, n.sub), preview(n, !!edit)]
      : n.lane === 'db'
        ? [h('b', {}, n.label), columnList(n)]
        : [n.method ? h('em', { class: `m ${n.method}` }, n.method) : h('em', { class: 'm EXT' }, 'EXT'), h('b', {}, n.label), n.kind === 'api' && usedBy(n.id)];
  // A click on a changed card shows the change. Once it is kept or discarded, the card is a card again.
  const change = () => (edit ? changed.find((f) => f.file === edit.file) : impactFor || replayAt !== null ? undefined : changesOf(n)[0]);
  const act = () => {
    const waits = change();
    // On the normal map also selected: the details are there when the user comes back from the code.
    if (!waits || !edit) select(n.id);
    if (waits) review.open(waits.id);
  };
  const el = button(`card ${n.lane} ${n.kind}${edit ? ' close' : ''}`, title, act, ...body);
  el.title = title;
  // Cards outlive the list of changes, so this is looked up when it is needed.
  el.addEventListener('pointerenter', () => (el.title = change() ? `${title}\nClick to see the change in code` : title));
  if (n.kind !== 'file') el.addEventListener('dblclick', () => setFocus({ seeds: [n.id], title: n.label }));
  return el;
}

/** How many screens call it: with no code of the API at hand, that is what there is to know about it. */
function usedBy(id: string): HTMLElement {
  const screens = new Set(graph!.edges.filter((e) => e.to === id && e.kind === 'call').map((e) => e.from)).size;
  return h('small', { class: 'uses' }, `${screens} ${screens === 1 ? 'screen' : 'screens'}`);
}

function columnList(n: FlowNode): HTMLElement | null {
  const cols = n.columns ?? [];
  if (!cols.length) return null;
  // Show the last one instead of "+1 more": it takes the same room.
  const shownCols = cols.slice(0, cols.length === SHOWN_COLUMNS + 1 ? cols.length : SHOWN_COLUMNS);
  const more = cols.length - shownCols.length;
  return h('ul', {}, ...shownCols.map((c) => h('li', {}, h('span', {}, c.name), c.type && h('small', {}, c.type))), more > 0 && h('li', { class: 'more' }, `+${more} more`));
}

function foldedCard(c: Card): HTMLElement {
  const m = c.members!;
  const api = m.every((n) => n.kind === 'api');
  const unit = api ? 'endpoint' : m[0].kind === 'missing' ? 'unmatched call' : c.lane === 'db' ? 'table' : c.lane === 'fe' ? 'screen' : m[0].kind === 'job' ? 'job' : m[0].kind === 'external' ? 'service' : 'route';
  const names = m.slice(0, 4).map((n) => n.label).join(', ');
  return button(`card folded ${c.lane}${m.every((n) => n.kind === 'missing') ? ' missing' : api ? ' service' : ''}`, `${c.title}, ${m.length} ${unit}s`,
    () => setFocus({ seeds: m.map((n) => n.id), title: c.title }),
    h('b', {}, api && icon('cloud'), c.title), h('span', { class: 'count' }, `${m.length} ${unit}${m.length === 1 ? '' : 's'}`), h('small', {}, names),
    c.lane === 'fe' && h('span', { class: 'thumbs' }, ...m.slice(0, 4).map(thumbnail)));
}

/** Changed files stand between the tables and the screens, but that does not make them backend code. */
function bandName(lane: Lane): Child[] {
  if (graph!.api && lane === 'be' && !closeup?.files.length) return [icon('cloud'), 'API', h('small', {}, graph!.api.host ?? 'outside this project')];
  const inBand = closeup?.files.length && lane === 'be' ? shown!.nodes.filter((n) => n.lane === lane) : [];
  if (inBand.length && inBand.every((n) => n.kind === 'file')) return ['Files'];
  return [inBand.some((n) => n.kind === 'file') ? `${LANE_NAME[lane]} and files` : LANE_NAME[lane], h('small', {}, stackFor(lane))];
}

function stackFor(lane: Lane): string {
  const nodes = graph!.nodes.filter((n) => n.lane === lane);
  if (lane === 'db') return [...new Set(nodes.map((n) => n.sub))].join(' + ');
  const roots = new Set(nodes.map((n) => n.file.split('/')[0]));
  return graph!.roots.filter((r) => roots.has(r.key)).map((r) => (r.stack ? `${r.key} (${r.stack})` : r.key)).join(' + ');
}

/** Not one card: three empty bands, each asking for another folder, would send the user the wrong way. */
function drawNothing(): void {
  // Its first files have no card of their own, but the close-up shows them.
  const none = !graph!.nodes.length && !closeup;
  nothing.hidden = !none;
  world.hidden = none;
  if (!none) return;
  const { fileCount, unread } = graph!;
  const add = h('button', { onclick: () => vscode.postMessage({ type: 'linkFolder' }) }, 'Add folder');
  const report = h('button', { class: 'text', title: 'Opens a form on GitHub in your browser', onclick: () => vscode.postMessage({ type: 'reportProject' }) }, 'Tell us what it is built with');
  // Mostly another language: a few scripts next to it do not make it a project we can read.
  if (unread && unread.files > fileCount) {
    return fill(nothing,
      h('h3', {}, `Agent Map cannot read ${unread.language} yet`),
      h('p', {}, 'It reads JavaScript, TypeScript, Dart, Python, Go, Java, Kotlin, Swift, PHP and SQL. If a part of your app is written in one of these, add its folder. The chat works with any project.'),
      add, report);
  }
  if (!fileCount) {
    return fill(nothing,
      h('h3', {}, 'No code here yet'),
      h('p', {}, 'Starting something new? Describe it in the chat, and the map fills up as Claude builds it. Is the code in another folder? Add it.'),
      add);
  }
  fill(nothing,
    h('h3', {}, 'No screens, routes or tables found'),
    h('p', {}, `Agent Map read ${fileCount.toLocaleString()} ${fileCount === 1 ? 'file' : 'files'}. For a library, a command line tool or a script that is normal: there is nothing to draw. The chat still works.`),
    h('p', {}, 'If this is an app, its other part may be in another folder, or it uses a framework Agent Map does not know yet.'),
    add, report);
}

function emptyHint(lane: Lane): HTMLElement {
  const link = (text: string) => h('button', { onclick: () => vscode.postMessage({ type: 'linkFolder' }) }, text);
  const direct = graph!.edges.some((e) => e.kind === 'data' && e.from.startsWith('fe:'));
  if (lane === 'be') {
    return h('p', { class: 'empty' }, direct ? 'The screens talk to the database directly. Is there a backend in another folder? ' : 'No backend code in this workspace. Is it in another folder? ', link('Add backend folder'));
  }
  if (lane === 'fe') return h('p', { class: 'empty' }, 'No screens in this workspace. Is the app in another folder? ', link('Add frontend folder'));
  return h('p', { class: 'empty' }, 'No tables or collections found in this code.');
}

function linePath(curve: Curve, level: Level): SVGElement {
  const { kind, ai, width } = lineStyle(curve, level);
  const path = svg('path', { d: curve.d, class: `line ${level} ${kind}${ai ? ' ai' : ''}`, 'stroke-width': width });
  const marker = `url(#${fewCalls() ? 'main' : level}-${ai ? 'ai' : kind})`;
  if (curve.startArrow) path.setAttribute('marker-start', marker);
  if (curve.endArrow) path.setAttribute('marker-end', marker);
  return path;
}

function drawLines(isLarge: boolean): void {
  mainGroup.replaceChildren();
  detailGroup.replaceChildren();
  litLines.replaceChildren();
  litPaths.clear();
  // The arrowheads are needed on a big map too, for the lit lines.
  lines.replaceChildren(defs(), mainGroup, detailGroup);
  drawn = [];
  if (isLarge) hasMain = true;
  else {
    const main = mainLines(scene!);
    hasMain = !!main;
    main?.forEach((c) => mainGroup.append(linePath(c, 'main')));
    drawn = curves(scene!).map((curve) => ({ curve, path: linePath(curve, 'detail') }));
    detailGroup.append(...drawn.map((d) => d.path));
  }
  lineDetail();
}

/** Screens and their API are all there is to see: then every arrow is worth drawing, as long as one can follow them. */
const fewCalls = () => !!graph?.api && !scene!.fold && scene!.links.filter((l) => l.kind !== 'nav').length <= MANY_CALLS;

/** Only the main lines at this zoom? */
function simple(): boolean {
  return hasMain && !closeup && !allLines && !fewCalls() && camera.z < Math.min(1.6, fitZoom * 1.4);
}

/** Zoomed out: main lines. Zoomed in: every line. Hovering a card shows its own lines at any zoom. */
function lineDetail(): void {
  const few = simple();
  view.classList.toggle('simple', few);
  view.classList.toggle('each', fewCalls());
  linesBtn.hidden = !hasMain || fewCalls();
  linesBtn.classList.toggle('on', allLines);
  linesBtn.setAttribute('aria-pressed', String(allLines));
  linesBtn.title = few ? 'Only the main lines are drawn. Zoom in, hover a card, or click here for all of them.' : 'Draw every line at any zoom';
  // Box titles keep a readable size when the map is small.
  // In steps, and only on the few titles: set higher up, it would restyle every card on every zoom step.
  const next = Math.round(Math.max(1, Math.min(2, 0.8 / camera.z)) * 10) / 10;
  if (next === inv) return;
  inv = next;
  sizeTitles();
}

let inv = 1;
function sizeTitles(): void {
  for (const el of world.querySelectorAll<HTMLElement>('h2, .boxhead')) el.style.setProperty('--inv', String(inv));
}

function defs(): SVGElement {
  const d = svg('defs', {});
  for (const [level, size] of [['main', 14], ['detail', 9]] as const) for (const kind of ['data', 'call', 'nav', 'ai']) {
    const m = svg('marker', { id: `${level}-${kind}`, viewBox: '0 0 10 10', refX: 8.5, refY: 5, markerWidth: size, markerHeight: size, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' });
    m.append(svg('path', { d: 'M1 1L9 5L1 9z', class: `head ${kind}` }));
    d.append(m);
  }
  return d;
}

let hoverTimer: number | undefined;
/** Wait a moment: crossing ten cards on the way to one must not light up ten paths. */
function hover(id: string | null): void {
  clearTimeout(hoverTimer);
  if (moving) return;
  hoverTimer = window.setTimeout(() => !moving && highlight(id ?? selected), 50);
}

/** Light up the whole path through one card, from table to screen, and dim the rest. */
function highlight(id: string | null): void {
  // In a close-up everything is part of the story, so every line is lit.
  const on = id && shown ? lit(id) : impact ? impactLit(impact) : closeup ? { path: new Set(closeup.ids), context: new Set<string>() } : null;
  litPath = on && { ...on, id: id ?? '' };
  clearTimeout(hoverTimer);
  view.classList.toggle('dimmed', !!on);
  for (const [cid, el] of cardEls) {
    el.classList.toggle('lit', isLitCard(cid));
    el.classList.toggle('selected', cid === selected);
  }
  if (big.on) return big.changed();
  for (const { curve, path } of drawn) {
    const is = isLit(curve);
    if (!is && path.parentNode === detailGroup) continue;
    path.classList.toggle('lit', is);
    path.classList.toggle('up', is && goesUp(curve));
    (is ? litLines : detailGroup).append(path);
  }
}

const isLitCard = (id: string) => !!litPath && (litPath.path.has(id) || litPath.context.has(id));
function isLit({ link: { from, to, kind } }: Curve): boolean {
  if (!litPath) return false;
  return kind === 'nav' ? from === litPath.id || to === litPath.id : litPath.path.has(from) && litPath.path.has(to);
}
/** Dashes travel in the direction the data moves. */
const goesUp = (curve: Curve) => (curve.link.kind === 'nav' ? curve.startArrow : curve.link.op === 'write');

const litPaths = new Map<Curve, SVGElement>();
/** Big maps: only the lit lines in view are elements. The ones that stay keep moving. */
function drawLit(list: Curve[]): void {
  const now = new Set(list);
  for (const [curve, path] of litPaths) {
    if (now.has(curve)) continue;
    path.remove();
    litPaths.delete(curve);
  }
  for (const curve of list) {
    if (litPaths.has(curve)) continue;
    const path = linePath(curve, 'detail');
    path.classList.add('lit');
    path.classList.toggle('up', goesUp(curve));
    litPaths.set(curve, path);
    litLines.append(path);
  }
}

function impactLit(i: Impact): { path: Set<string>; context: Set<string> } {
  const path = new Set<string>();
  for (const id of [...i.source, ...i.via.keys()]) {
    const card = cardOf(id);
    if (card) path.add(card.id);
  }
  return { path, context: new Set() };
}

function lit(id: string): { path: Set<string>; context: Set<string> } {
  const card = cardsByNode.get(id);
  if (!card?.members) return pathThrough(shown!, [id]);
  // Folded: only the direct neighbours. Longer paths between whole boxes would light up everything.
  const near = scene!.links.filter((l) => l.from === id || l.to === id);
  return { path: new Set([id, ...near.flatMap((l) => [l.from, l.to])]), context: new Set() };
}

// ---------- bar, details, status ----------

function drawBar(folded: boolean): void {
  closeBar.hidden = !closeup;
  if (closeup) {
    const names = closeup.changed.map((id) => nodeOf(id)).filter((n) => !!n).map((n) => (n.method ? `${n.method} ${n.label}` : n.label));
    fill(closeWhat, h('b', {}, 'Claude is changing '), names.join(' → '), closeup.more > 0 && h('small', {}, ` +${closeup.more} more connected`));
    closeWhat.title = names.join(' → ');
  }
  fill(crumbs,
    focus ? h('button', { class: 'crumb', onclick: () => setFocus(null) }, 'All') : h('strong', {}, 'All'),
    focus && h('span', {}, '›'), focus && h('strong', {}, focus.title),
  );
  allBtn.hidden = shown!.nodes.length <= FOLD_ABOVE;
  allBtn.textContent = folded ? 'Show everything' : 'Show summary';
  navBtn.hidden = folded;
  navBtn.classList.toggle('on', showNav);
  navBtn.setAttribute('aria-pressed', String(showNav));
  const missing = graph!.nodes.filter((n) => n.kind === 'missing').length;
  aiBtn.title = missing ? `${missing} frontend calls have no backend route yet` : 'Let your own AI find links the code reader missed';
  drawStatus();
}

function drawStatus(): void {
  const problem = failed && h('span', { class: 'warn' }, 'Could not read the code. ', h('button', { class: 'text', onclick: () => { failed = false; vscode.postMessage({ type: 'refresh' }); drawStatus(); } }, 'Try again'));
  if (!graph) return fill(status, problem || busy || 'Reading the code…');
  const count = (f: (n: FlowNode) => boolean) => graph!.nodes.filter(f).length;
  const missing = count((n) => n.kind === 'missing');
  refill(status,
    problem,
    !!graph.limit && h('span', { class: 'warn', title: 'To make room, right-click a folder you do not need in the Explorer and choose "Hide from Map", or right-click a card' }, `Too many files: only the first ${graph.limit.toLocaleString()} were read. Hide folders to make room`),
    h('span', {}, graph.api
      ? [[count((n) => n.lane === 'fe'), 'screen'], [count((n) => n.kind === 'api'), 'API endpoint'], [count((n) => n.lane === 'db'), 'table']].filter(([n]) => n).map(([n, what]) => `${n} ${what}${n === 1 ? '' : 's'}`).join(' · ')
      : `${count((n) => n.lane === 'fe')} screens · ${count((n) => n.kind === 'endpoint')} routes · ${count((n) => n.lane === 'db')} tables`),
    lost.length > 0 && h('span', { class: 'lost' },
      h('button', { title: 'They matched a route before Claude began. Click to see them', onclick: () => showImpact({ kind: 'lost' }) }, `${lost.length} ${lost.length === 1 ? 'call no longer matches' : 'calls no longer match'} a route`),
      h('button', { 'aria-label': 'Dismiss this warning', title: 'Dismiss', onclick: () => vscode.postMessage({ type: 'dismissLost' }) }, '×')),
    missing > 0 && h('button', { class: 'warn', title: 'Click to see them', onclick: () => setFocus({ seeds: graph!.nodes.filter((n) => n.kind === 'missing').map((n) => n.id), title: 'Calls without a backend match' }) }, `${missing} ${missing === 1 ? 'call' : 'calls'} without a backend match`),
    aiLinks > 0 && h('span', { class: 'ailinks' }, `${aiLinks} AI ${aiLinks === 1 ? 'link' : 'links'} `, h('button', { onclick: () => vscode.postMessage({ type: 'clearAi' }) }, 'Remove')),
    busy && h('span', { class: 'busy' }, busy),
    h('span', { class: 'grow' }),
    changedFiles().length > 0 && h('button', { class: 'text', title: 'The prompt shown on the map. The arrows beside the replay slider go to another one', onclick: () => showImpact({ kind: 'changes' }) }, 'What may this prompt break?', testedOfChanges()),
    activity.label && h('span', { class: `agent${activity.running ? ' running' : ''}`, title: activity.label }, activity.label),
    h('span', { class: 'key' }, h('i', { class: 'read' }), 'read', h('i', { class: 'edited' }), 'edited', h('i', { class: 'created' }), 'created',
      ...(Object.values(activity.files).includes('deleted') ? [h('i', { class: 'deleted' }), 'deleted'] : [])),
  );
}

/** How far the user is with testing. Worked out only for those who use the boxes: it walks the whole graph. */
function testedOfChanges(): string {
  if (!tested.size) return '';
  const i = impactOf(graph!, [...new Set(changedFiles().flatMap((f) => nodesOfFile(graph!, f)))]);
  const screens = graph!.nodes.filter((n) => n.lane === 'fe' && (i.source.has(n.id) || i.via.has(n.id)));
  const done = screens.filter((n) => tested.has(n.id)).length;
  return done ? ` ${done} of ${screens.length} tested` : '';
}

const compareWith = (file: string) => vscode.postMessage({ type: 'compare', file });
/** Changed since the last commit, and run by this card. What the chat changed has a button of its own. */
const uncommittedOf = (n: FlowNode) => {
  const own = new Set(changesOf(n).map((f) => f.file));
  return [...uncommitted].filter((f) => !own.has(f) && (f === n.file || nodesTouched(graph!, f).includes(n.id))).sort((a, b) => Number(b === n.file) - Number(a === n.file)).slice(0, 3);
};

/** Waiting changes in the code of a card. More than a few would push everything else out of the panel. */
const changesOf = (n: FlowNode) => changed.filter((f) => f.file && (f.file === n.file || nodesTouched(graph!, f.file).includes(n.id))).slice(0, 3);

/** What the details panel is about. */
let detailsOf = '';
function drawDetails(): void {
  const n = selected ? nodeOf(selected) : undefined;
  details.hidden = !n && !impact;
  const i = impactFor;
  const about = n ? n.id : i ? `${i.kind} ${i.kind === 'node' ? i.id : i.kind === 'file' ? i.file : i.kind === 'commit' ? `${i.commit.repo} ${i.commit.hash}` : ''}` : '';
  // Something else begins at the top. The same, drawn again, stays where it was scrolled to.
  if (about !== detailsOf) details.scrollTop = 0;
  detailsOf = about;
  if (!n && impact) return drawImpact(impact);
  if (!n || !graph) return;
  const row = (e: FlowEdge, otherId: string) => {
    const o = nodeOf(otherId)!;
    const arrow = e.kind === 'nav' ? '' : e.op === 'both' ? 'reads, writes' : e.op === 'write' ? 'writes' : 'reads';
    return h('li', {},
      h('button', { class: `item ${o.lane}`, onclick: () => select(o.id) }, o.method ? h('em', { class: `m ${o.method}` }, o.method) : null, o.label),
      (e.source === 'ai' || e.why || arrow) && h('span', { class: 'how' }, e.source === 'ai' ? `AI: ${e.why || 'suggested'}` : e.why ?? arrow),
      e.file ? h('button', { class: 'src', title: `Open ${e.file}:${e.line}`, onclick: () => vscode.postMessage({ type: 'open', file: e.file, line: e.line }) }, `${e.file.split('/').pop()}:${e.line}`) : null);
  };
  const part = (title: string, edges: FlowEdge[], other: (e: FlowEdge) => string) =>
    edges.length > 0 && h('div', {}, h('h4', {}, title), h('ul', {}, ...edges.map((e) => row(e, other(e)))));
  const edges = closeup ? [...graph.edges, ...closeup.uses] : graph.edges;
  const from = edges.filter((e) => e.from === n.id);
  const to = edges.filter((e) => e.to === n.id);
  const none = from.length + to.length === 0;
  fillDetails(
    h('div', { class: 'top' }, h('span', { class: `tag ${n.lane}` }, { table: 'Table', endpoint: 'Route', job: 'Background job', missing: 'No backend found', external: 'External API', api: 'API', screen: 'Screen', file: 'File' }[n.kind]),
      h('button', { class: 'close', 'aria-label': 'Close details', onclick: () => select(null) }, '×')),
    h('h3', {}, n.method ? h('em', { class: `m ${n.method}` }, n.method) : null, n.label),
    n.file ? h('button', { class: 'src', onclick: () => vscode.postMessage({ type: 'open', file: n.file, line: n.line }) }, `${n.file}:${n.line}`) : null,
    n.kind === 'api' && h('p', {}, `Runs ${n.sub.includes('.') ? `on ${n.sub}, ` : ''}outside of this project. Is its code in another folder? Add it to see its routes and tables.`),
    n.kind === 'api' && h('button', { class: 'wide', onclick: () => vscode.postMessage({ type: 'linkFolder' }) }, 'Add backend folder'),
    ...otherMethod(graph, n).slice(0, 3).map((r) => h('p', {}, `A route with this path exists, but for ${r.method}: `, h('button', { class: 'text', onclick: () => select(r.id) }, `${r.method} ${r.label}`))),
    n.kind === 'missing' && h('p', {}, 'The frontend calls this, but no route for it was found. Add the backend folder, or let your AI find it.'),
    ...changesOf(n).map((f) => h('button', { class: 'wide', title: f.name, onclick: () => review.open(f.id) }, `Show the change in ${fileName(f.name)}`)),
    ...uncommittedOf(n).map((f) => h('button', { class: 'wide', title: f, onclick: () => compareWith(f) }, `Compare ${fileName(f)} with the last commit`)),
    h('button', { class: 'wide', title: 'Puts it into the text box of the chat. Nothing is sent', onclick: () => askClaude(n) }, 'Ask Claude about this'),
    n.kind !== 'file' && h('button', { class: 'wide', onclick: () => setFocus({ seeds: [n.id], title: n.label }) }, 'Show only this flow'),
    n.kind !== 'external' && n.kind !== 'file' && n.lane !== 'fe' && h('button', { class: 'wide', onclick: () => showImpact({ kind: 'node', id: n.id }) }, n.kind === 'missing' ? 'Who calls this?' : 'What breaks if I change this?'),
    (n.lane === 'fe' || n.kind === 'file') && h('button', { class: 'wide', onclick: () => showImpact({ kind: 'file', file: n.file }) }, 'What breaks if I change this?'),
    part(n.lane === 'fe' ? 'Gets and sends data' : 'Tables', from.filter((e) => e.kind !== 'nav'), (e) => e.to),
    part('Used by', to.filter((e) => e.kind !== 'nav'), (e) => e.from),
    part('Goes to', from.filter((e) => e.kind === 'nav'), (e) => e.to),
    part('Reached from', to.filter((e) => e.kind === 'nav'), (e) => e.from),
    none && h('p', {}, 'No links found in the code.'),
    !!n.columns?.length && h('div', {}, h('h4', {}, `Columns (${n.columns.length})`), h('ul', { class: 'cols' }, ...n.columns.map((c) => h('li', {}, h('span', {}, c.name), c.type && h('small', {}, c.type))))),
  );
}

/** A table's file may only be the first code that uses it, and a call without a route has none: then the name has to do. */
function askClaude(n: FlowNode): void {
  const own = n.kind === 'screen' || n.kind === 'endpoint' || n.kind === 'job' || n.kind === 'file';
  const name = { table: `the table ${n.label}`, screen: `the screen "${n.label}"`, missing: `the call ${nameOf(n)}`, api: `the call ${nameOf(n)}`, external: n.label, endpoint: nameOf(n), job: `the job ${n.label}`, file: n.label }[n.kind];
  vscode.postMessage({ type: 'askClaude', name, file: own && n.file ? n.file : undefined });
}

function fillDetails(...children: Child[]): void {
  const keys = !!details.querySelector(':focus-visible');
  // The button led to another card: its own is gone, but the keyboard stays in the panel.
  if (!refill(details, ...children) && keys) details.querySelector<HTMLElement>('.close')?.focus();
}

/** What the agent touched so far (or up to the replayed step), and the impact, on the cards. */
function drawActivity(): void {
  if (!graph) return;
  const steps = activity.trail;
  const at = replayAt ?? steps.length;
  const files = replayAt === null ? activity.files : Object.fromEntries(Object.entries(activityUpTo(steps, at)).map(([f, a]) => [f, a.state]));
  const current = replayAt === null ? (activity.running ? activity.latest : null) : (steps[at - 1]?.path ?? null);

  const state = new Map<string, FileState>();
  for (const [file, s] of Object.entries(files)) {
    for (const id of nodesTouched(graph!, file)) {
      const prev = state.get(id);
      if (!prev || STATE_RANK[s] > STATE_RANK[prev]) state.set(id, s);
    }
  }
  // Tables get no color from a file, but in the close-up it is known which one is meant.
  if (replayAt === null) for (const [id, s] of tableStates) state.set(id, s);
  const now = new Set(current ? nodesTouched(graph!, current) : []);
  if (closeup) {
    // Here it is known which route of a file was changed: its neighbours are not marked with it.
    for (const id of closeup.ids) {
      const edit = closeup.edits.get(id);
      if (edit && (!state.has(id) || state.get(id) === 'read')) state.set(id, edit.action === 'create' ? 'created' : 'edited');
      if (edit) continue;
      now.delete(id);
      if (state.get(id) !== 'read') state.delete(id);
    }
  }
  const old = marks;
  marks = new Map();
  // For a file, the nodes running its code are affected; only a clicked node is itself the thing to change.
  const byNode = impactFor?.kind === 'node' || impactFor?.kind === 'lost';
  for (const c of scene?.cards ?? []) {
    const ids = c.members ? c.members.map((n) => n.id) : [c.id];
    let top: FileState | undefined;
    for (const id of ids) {
      const s = state.get(id);
      if (s && (!top || STATE_RANK[s] > STATE_RANK[top])) top = s;
    }
    const hit = impact ? ids.filter((id) => impact!.via.has(id) || (!byNode && impact!.source.has(id))).length : 0;
    const source = !!impact && byNode && ids.some((id) => impact!.source.has(id));
    const commit = impactFor?.kind === 'commit' ? impactFor.commit : undefined;
    const touched = commit && ids.some((id) => impact!.source.has(id));
    const isNow = ids.some((id) => now.has(id));
    if (!top && !hit && !source && !isNow) continue;
    marks.set(c.id, {
      state: top, now: isNow, impact: source ? 'source' : hit ? 'hit' : undefined,
      badge: source ? (impactFor?.kind === 'lost' ? 'no route found' : 'change here') : hit && !c.members && tested.has(c.id) ? 'tested by you' : touched && !c.members ? (commit.hash ? 'runs code of this commit' : 'runs changed code') : hit ? (c.members ? `${hit} of ${ids.length} may be affected` : 'may be affected') : top,
    });
  }
  for (const [id, el] of cardEls) if (marks.has(id) || old.has(id)) dress(el, id);
  big.changed();
  if (replayAt === null) agent.endReplay();
  else agent.replay(at, steps[at - 1] ? asStep(steps[at - 1]) : null);
  drawPlayer();
}

function set(el: HTMLElement, key: string, value: string | undefined): void {
  if (el.dataset[key] === value) return;
  if (value) el.dataset[key] = value;
  else delete el.dataset[key];
}

// ---------- replay ----------

const VERB = { read: 'Read', edit: 'Edited', create: 'Created', delete: 'Deleted' } as const;

function drawPlayer(): void {
  const steps = activity.trail;
  prompts.update(activity.prompt);
  player.hidden = !steps.length && activity.recording === undefined;
  if (!steps.length) {
    // A prompt that has just begun, among others that can be looked at.
    if (activity.prompt) return void (player.contains(scrub) || !player.contains(prompts.el) ? refill(player, prompts.el) : undefined);
    if (activity.recording) return fill(player, h('span', {}, 'Recording is on: what Claude does in this folder shows up here.'));
    return fill(player, h('span', {}, "See Claude's work live on the map."),
      h('button', { class: 'text', onclick: () => vscode.postMessage({ type: 'recordingSetting' }) }, 'Turn on recording'));
  }
  const at = replayAt ?? steps.length;
  const step = steps[at - 1];
  const names = step ? [...new Set(nodesTouched(graph!, step.path).map((id) => nodeOf(id)!.label))] : [];
  const shared = step ? sharedBy(graph!, step.path) : 0;
  // Keep the slider itself: replacing it would end a drag.
  if (!player.contains(scrub)) refill(player, playBtn, h('span', { class: 'track' }, scrub, ticks), prompts.el, caption);
  drawTicks(steps);
  playBtn.textContent = playTimer === undefined ? '▶' : '❚❚';
  playBtn.setAttribute('aria-label', playTimer === undefined ? 'Replay what Claude did' : 'Pause');
  scrub.max = String(steps.length);
  scrub.value = String(at);
  refill(caption,
    h('b', {}, replayAt === null ? `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}` : `${at} of ${steps.length}`),
    replayAt === null ? 'Replay what Claude did' : step ? h('button', { class: 'text', title: `Open ${step.path}`, onclick: () => vscode.postMessage({ type: 'open', file: step.path, line: 1 }) }, `${VERB[step.action]} ${fileName(step.path)}`) : 'Start',
    replayAt !== null && step && step.action !== 'read' && uncommitted.has(step.path) && h('button', { class: 'text', title: 'Show this file next to how it was in the last commit', onclick: () => compareWith(step.path) }, 'Compare'),
    replayAt !== null && step && shared > 0 && h('button', { class: 'text', onclick: () => showImpact({ kind: 'file', file: step.path }) }, `Shared code, used by ${shared} on the map: show them`),
    replayAt !== null && step && !shared && h('small', {}, names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '') : 'not on the map'));
}

const playBtn = h('button', { class: 'play', title: 'Replay (Space)', onclick: () => play() });
const prompts = createPromptSteps((go) => {
  leaveCloseUp();
  pause();
  vscode.postMessage({ type: 'prompt', go });
});
const scrub = h('input', { type: 'range', min: 0, max: 0, 'aria-label': 'Step' });
const caption = h('span', { class: 'caption' });
/** Under the slider: where in the work the edits are. */
const ticks = h('i', { class: 'ticks' });
const TICK = { read: 'transparent', edit: 'var(--edited)', create: 'var(--created)', delete: 'var(--deleted)' };
function drawTicks(steps: { action: keyof typeof TICK }[]): void {
  const parts = strip(steps);
  const at = (i: number) => `${((i / parts.length) * 100).toFixed(2)}%`;
  const image = `linear-gradient(90deg, ${parts.map((a, i) => `${TICK[a]} ${at(i)} ${at(i + 1)}`).join(', ')})`;
  if (ticks.dataset.image === image) return;
  ticks.dataset.image = image;
  ticks.style.backgroundImage = image;
}
scrub.addEventListener('input', () => {
  leaveCloseUp();
  pause();
  const v = Number(scrub.value);
  if (impactFor) showImpact(null); // as in play(): its colors would cover those of the step
  replayAt = v >= activity.trail.length ? null : v;
  drawActivity();
});

function pause(): void {
  clearInterval(playTimer);
  playTimer = undefined;
}

function play(): void {
  const total = activity.trail.length;
  if (!total) return;
  if (playTimer !== undefined) {
    pause();
    return drawActivity();
  }
  leaveCloseUp();
  if (impactFor) showImpact(null); // two stories in one picture confuse
  if (selected) select(null);
  if (replayAt === null || replayAt >= total) replayAt = 0;
  // About 25 s for a long prompt, but slow enough to follow every hop.
  const every = Math.max(450, Math.min(1100, 25_000 / total));
  playTimer = window.setInterval(() => {
    replayAt = Math.min((replayAt ?? 0) + 1, activity.trail.length);
    if (replayAt >= activity.trail.length) {
      pause(); // stays on the last step
      if (agent.busy()) replayAt = null; // but not while there is something new to see
    }
    drawActivity();
  }, every);
  drawActivity();
}

// ---------- impact ----------

function computeImpact(): Impact | null {
  if (!graph || !impactFor) return null;
  if (impactFor.kind === 'node') return nodeOf(impactFor.id) ? impactOf(graph, [impactFor.id]) : null;
  if (impactFor.kind === 'lost') {
    // Only the screens whose call matched before. Others may have called the same missing route all along.
    const from = new Set(lost.map((c) => c.from));
    const i = impactOf(graph, [...new Set(lost.map((c) => c.to))].filter((id) => nodeOf(id)));
    return i.source.size ? { ...i, via: new Map([...i.via].filter(([id]) => from.has(id))), entry: new Set() } : null;
  }
  const files = impactFor.kind === 'file' ? [impactFor.file] : impactFor.kind === 'commit' ? impactFor.commit.files : changedFiles();
  return impactOf(graph, [...new Set(files.flatMap((f) => nodesOfFile(graph!, f)))]);
}

const changedFiles = () => Object.keys(activity.files).filter((f) => activity.files[f] !== 'read');

function showImpact(next: ImpactOf | null): void {
  // "Not committed yet" comes again with every file that changes: that must not throw the user out of a part of the map.
  const again = next?.kind === 'commit' && impactFor?.kind === 'commit' && next.commit.repo === impactFor.commit.repo && next.commit.hash === impactFor.commit.hash;
  if (next) {
    leaveCloseUp();
    pause();
    replayAt = null;
  }
  if (next?.kind !== 'commit') git.forget();
  impactFor = next;
  impact = computeImpact();
  if (!impact) impactFor = null;
  // The source must be visible: leave a view that does not contain it.
  const missing = impact && [...impact.source, ...impact.via.keys()].some((id) => !cardOf(id));
  selected = null;
  if (missing && focus && !again) {
    setFocus(null);
  } else {
    drawActivity();
    highlight(null);
    drawDetails();
    drawStatus();
  }
}

function drawLost(): void {
  fillDetails(
    h('div', { class: 'top' }, h('span', { class: 'tag impact' }, 'After Claude’s work'), h('button', { class: 'close', 'aria-label': 'Close', onclick: () => showImpact(null) }, '×')),
    h('h3', {}, `${lost.length} ${lost.length === 1 ? 'call no longer matches' : 'calls no longer match'} a route`),
    h('p', { class: 'sum' }, 'They matched one before Claude began. The route or the call may have been renamed, or the map cannot read the new code.'),
    h('ul', {}, ...lost.map((c) => h('li', {},
      h('button', { class: 'item fe', onclick: () => showOnMap(c.from) }, nodeOf(c.from)?.label ?? c.from),
      h('span', { class: 'how' }, `calls ${c.call}`),
      h('span', { class: 'how' }, c.route === c.call ? 'that route is not found any more' : `matched ${c.route} before`),
      h('button', { class: 'src', title: `Open ${c.file}:${c.line}`, onclick: () => vscode.postMessage({ type: 'open', file: c.file, line: c.line }) }, `${fileName(c.file)}:${c.line}`)))),
    h('button', { class: 'wide', onclick: () => vscode.postMessage({ type: 'dismissLost' }) }, 'Dismiss'));
}

function drawImpact(i: Impact): void {
  if (impactFor!.kind === 'lost') return drawLost();
  const g = graph!;
  const of = impactFor!;
  const list = affected(g, i);
  const node = of.kind === 'node' ? nodeOf(of.id) : undefined;
  const title = node ? node.label : of.kind === 'file' ? fileName(of.file) : of.kind === 'commit' ? of.commit.title : 'Changes of this prompt';
  // For a file, the nodes running its code are the first to be affected.
  const own = of.kind === 'node' ? [] : g.nodes.filter((n) => i.source.has(n.id));
  const lane = (l: Lane) => [...own, ...list].filter((n) => n.lane === l);
  const screens = lane('fe');
  const total = screens.length;
  const done = screens.filter((n) => tested.has(n.id)).length;
  const row = (n: FlowNode) => {
    const via = i.via.get(n.id);
    const edge = via && g.edges.find((e) => e.from === n.id && e.to === via);
    return h('li', { class: n.lane === 'fe' && tested.has(n.id) ? 'tested' : undefined },
      n.lane === 'fe' && h('input', { type: 'checkbox', 'data-screen': n.id, checked: tested.has(n.id), title: 'Tested. The tick goes away when code of this screen changes', 'aria-label': `${n.label} tested`,
        onchange: (e: Event) => vscode.postMessage({ type: 'test', screen: n.id, done: (e.target as HTMLInputElement).checked }) }),
      h('button', { class: `item ${n.lane}`, onclick: () => showOnMap(n.id) }, n.method ? h('em', { class: `m ${n.method}` }, n.method) : null, n.label),
      // Two screens may share a title; the route tells them apart.
      n.lane === 'fe' && n.sub && h('span', { class: 'how' }, n.sub),
      !via ? h('span', { class: 'how' }, 'runs this code') : !(node && via === node.id) && h('span', { class: 'how' }, `through ${nodeOf(via)?.label ?? ''}`),
      edge && edge.file ? h('button', { class: 'src', title: `Open ${edge.file}:${edge.line}`, onclick: () => vscode.postMessage({ type: 'open', file: edge.file, line: edge.line }) }, `${fileName(edge.file)}:${edge.line}`) : null);
  };
  const part = (name: string, nodes: FlowNode[]) => nodes.length > 0 && h('div', {}, h('h4', {}, `${name} (${nodes.length})`), h('ul', {}, ...nodes.map(row)));
  const all = [...i.source, ...i.via.keys()];
  fillDetails(
    h('div', { class: 'top' }, h('span', { class: 'tag impact' }, of.kind !== 'commit' ? 'What may break' : of.commit.hash ? `Commit ${of.commit.hash.slice(0, 7)}` : 'Git'), h('button', { class: 'close', 'aria-label': 'Close impact', onclick: () => showImpact(null) }, '×')),
    h('h3', {}, title),
    of.kind === 'changes' && !!activity.label && h('p', {}, h('b', {}, activity.label)),
    of.kind === 'changes' && h('p', {}, `${changedFiles().length} changed ${changedFiles().length === 1 ? 'file' : 'files'}`),
    of.kind === 'commit' && h('p', {}, `${of.commit.files.filter((f) => nodesOfFile(g, f).length).length} of ${of.commit.fileCount} changed ${of.commit.fileCount === 1 ? 'file' : 'files'} found on the map.${g.limit ? '' : ' The others are in no screen, route or table it knows.'}`),
    h('p', { class: 'sum' }, list.length + own.length === 0
      ? `${of.kind === 'node' ? 'Nothing on the map uses this.' : 'No screen or route on the map runs this code.'} That does not mean it is safe to change: the map can miss links${g.limit ? ', and this project has more files than were read' : ''}.`
      : `${total} ${total === 1 ? 'screen' : 'screens'} may be affected. Test ${total === 1 ? 'it' : 'these'} after a change.${done ? ` ${done} of ${total} tested by you.` : ''}`),
    all.length > 1 && h('button', { class: 'wide', onclick: () => { focus = { seeds: all, title: `Impact of ${title}`, only: true }; save(); render(true); } }, 'Show only what is affected'),
    part('Screens', screens),
    part('Routes and jobs', lane('be')),
    of.kind !== 'node' && part('Tables declared here', lane('db')),
    part('Also worth a look: opens an affected screen', g.nodes.filter((n) => i.entry.has(n.id)).slice(0, 12)),
    of.kind === 'changes' ? offMap(changedFiles(), 0) : of.kind === 'commit' && offMap(of.commit.files, of.commit.fileCount - of.commit.files.length),
  );
}

const OFF_MAP = 12;
/** Changed files without a card: settings, tests, migrations. Easily forgotten, just because the map is silent about them. */
function offMap(files: string[], unlisted: number): HTMLElement | false {
  const off = files.filter((f) => !nodesOfFile(graph!, f).length);
  const more = off.length - OFF_MAP;
  return off.length > 0 && h('div', {}, h('h4', {}, `Not on the map (${off.length})`), h('ul', {},
    ...off.slice(0, OFF_MAP).map((f) => {
      const differs = uncommitted.has(f);
      return h('li', {}, h('button', { class: 'src', title: differs ? `Compare ${f} with the last commit` : `Open ${f}`, onclick: () => (differs ? compareWith(f) : vscode.postMessage({ type: 'open', file: f, line: 1 })) }, f.slice(f.indexOf('/') + 1)));
    }),
    more > 0 && h('li', {}, `${more} more`),
    unlisted > 0 && h('li', {}, `${unlisted} other changed ${unlisted === 1 ? 'file was' : 'files were'} not looked at`)));
}

/** Point at a node without leaving the impact view. */
function showOnMap(id: string): void {
  if (!cardOf(id) && focus && nodeOf(id)) {
    // Not in the part being looked at: a screen that opens an affected one, for example.
    focus = null;
    save();
    render(true);
  }
  const card = cardOf(id);
  if (!card) return;
  reveal(card.id);
  big.element(card.id)?.animate([{ outline: '3px solid var(--impact)', outlineOffset: '3px' }, { outline: '3px solid transparent', outlineOffset: '10px' }], { duration: 900 });
}

// ---------- close-up ----------

/** Claude is changing something: show that, large. The agent decides when; null: the work is over. */
function showWork(work: MapStep[] | null): boolean {
  closeWork = work ?? [];
  if (!work) return turnTo(null);
  return lookingElsewhere() ? false : turnTo(graph && closeUpOf(graph, work));
}

/** With the details panel, which comes and goes with a click. */
const mapWidth = () => view.clientWidth + details.offsetWidth;

/** The user opened something on the map or is replaying: that is not taken away from them. */
const lookingElsewhere = () => !!selected || !!impactFor || replayAt !== null;

/** Enter, change or leave the close-up. True: the map was drawn anew. */
function turnTo(next: CloseUp | null): boolean {
  if (sameCloseUp(closeup, next)) return false;
  const [cards, cam] = [cardsByNode, { ...camera }];
  const before = (id: string) => (cards.has(id) ? onScreen(cards.get(id)!, cam) : undefined);
  if (!closeup) mapBefore = { camera: byUser, w: mapWidth(), h: view.clientHeight };
  closeup = next;
  for (const n of next ? graph!.nodes : []) {
    const edit = n.lane === 'db' && next!.edits.get(n.id);
    // Only once it is done: it may still be denied.
    if (edit && edit.phase === 'end') tableStates.set(n.id, edit.action === 'create' ? 'created' : 'edited');
  }
  if (next) {
    render(true);
    arrive(scene!.cards, cardEls, before, camera, [lines, litLines]);
  } else {
    const was = mapBefore;
    mapBefore = null;
    // In a window of another size the old position means nothing.
    render(true, was && was.w === mapWidth() && was.h === view.clientHeight ? was.camera : null);
    if (selected) reveal(selected);
    fadeIn(world);
  }
  return true;
}

/** The user wants the whole map back, and keeps it while this work goes on. */
function leaveCloseUp(): void {
  if (!closeup) return;
  agent.dismiss();
  showWork(null);
}

/** The same, when the map is drawn anew anyway. */
function dropCloseUp(): void {
  if (!closeup) return;
  agent.dismiss();
  closeup = mapBefore = null;
  closeWork = [];
}

// ---------- actions ----------

function select(id: string | null): void {
  selected = id;
  if (id) agent.hold(); // the user is looking at something
  if (id && impactFor) {
    endImpact();
    drawActivity();
  }
  if (id && !cardsById.has(id)) {
    const n = nodeOf(id);
    if (n) return setFocus({ seeds: [id], title: n.label });
  }
  highlight(id);
  drawDetails();
  if (id) reveal(id);
}

/** The Git corner too: what it believes to be on the map, it shows again when those files change. */
function endImpact(): void {
  impactFor = impact = null;
  git.forget();
}

/** The details panel takes room on the right: move the map if it now covers the card. */
function reveal(id: string): void {
  const c = cardsById.get(id);
  if (!c) return;
  const pad = 24;
  const at = { l: c.x * camera.z + camera.x, t: c.y * camera.z + camera.y, r: (c.x + c.w) * camera.z + camera.x, b: (c.y + c.h) * camera.z + camera.y };
  camera.x += Math.min(0, view.clientWidth - pad - at.r) || Math.max(0, pad - at.l);
  camera.y += Math.min(0, view.clientHeight - pad - at.b) || Math.max(0, pad - at.t);
  apply();
}

function setFocus(next: Focus | null): void {
  agent.hold();
  dropCloseUp();
  focus = next;
  selected = next?.seeds.length === 1 ? next.seeds[0] : null;
  if (selected) endImpact(); // as in select(): the panel is about the card now
  save();
  renderSoon();
}

/** Exactly what the map looked like when it was first opened. */
function reset(): void {
  agent.hold();
  dropCloseUp();
  pause();
  replayAt = null;
  endImpact();
  focus = null;
  selected = null;
  showAll = false;
  showNav = true;
  allLines = false;
  search.value = '';
  results.hidden = true;
  save();
  render(true);
}

function toggleAll(): void {
  dropCloseUp();
  showAll = !showAll;
  save();
  renderSoon();
}

// ---------- camera ----------

/** Where fit() put the camera: tells whether the user (or the agent) has moved the map since. */
let fitted: typeof camera | null = null;
/** Where the user moved the map to, since it was fitted. What the agent did to it does not count. */
let byUser: typeof camera | null = null;

let frame = 0;
/** Input can arrive several times per frame; the map moves once. */
function apply(): void {
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})`;
    lineDetail();
    big.sync(moving);
    agent.sync();
  });
}

/** Where the pointer is, and where it was when the map last moved. */
let pointer: { x: number; y: number } | null = null;
let slid: { x: number; y: number } | null = null;
window.addEventListener('pointermove', (e) => (pointer = { x: e.clientX, y: e.clientY }));

let moving = false;
let paintedAt = 1;
let settleTimer: number | undefined;
/**
 * While the camera moves, the browser slides and scales the picture it already has (will-change).
 * When it rests, the map is painted once more, sharp at the new size.
 */
function move(user = true): void {
  if (user) byUser = { ...camera };
  slid = pointer;
  const ratio = camera.z / paintedAt;
  // A long zoom: repaint on the way, or it gets blurry (in) or needs too much memory (out).
  if (!moving || ratio > 2 || ratio < 0.5) {
    const again = moving;
    moving = true;
    paintedAt = camera.z;
    world.classList.remove('moving');
    if (again) requestAnimationFrame(() => moving && world.classList.add('moving'));
    else world.classList.add('moving');
  }
  clearTimeout(settleTimer);
  settleTimer = window.setTimeout(() => {
    moving = false;
    world.classList.remove('moving');
    big.sync(false);
  }, 160);
  apply();
}

function fit(at?: typeof camera | null): void {
  if (!scene) return;
  const w = view.clientWidth;
  const hgt = view.clientHeight;
  // Never so small that nothing can be read: rather start at the top and let the user scroll.
  if (closeup) return fitCloseUp(scene, w, hgt);
  const top = git.el.hidden ? 30 : 54;
  const [least, most, edge] = [0.3, 1.15, 26 + top];
  const z = Math.max(least, Math.min(most, (w - 48) / scene.w, (hgt - edge) / scene.h));
  fitZoom = z;
  // Rows are centered, so on a map wider than the view the middle has cards and the left corner may not.
  camera = { z, x: (w - scene.w * z) / 2, y: Math.max(top, (hgt - scene.h * z) / 2) };
  fitted = { ...camera };
  byUser = at ?? null;
  if (at) camera = { ...at };
  apply();
}

/** Large enough to read. If not all of it fits then, what is being changed right now is in the middle. */
function fitCloseUp(s: Scene, w: number, hgt: number): void {
  // Room for the title above and the player below.
  const [top, bottom, side] = [52, 50, 16];
  // Several agents change things in different places: seeing all of them matters more than the size.
  const least = new Set(closeWork.map((s) => s.agent)).size > 1 ? 0.55 : 0.85;
  const z = Math.max(least, Math.min(1.8, (w - 2 * side) / s.w, (hgt - top - bottom) / s.h));
  const age = (id: string) => closeWork.indexOf(closeup!.edits.get(id)!);
  const newest = cardOf([...closeup!.changed].sort((a, b) => age(b) - age(a))[0]) ?? s;
  const along = (size: number, from: number, to: number, middle: number) =>
    size * z <= to - from ? (from + to - size * z) / 2 : Math.max(to - size * z, Math.min(from, (from + to) / 2 - middle * z));
  camera = { z, x: along(s.w, side, w - side, newest.x + newest.w / 2), y: along(s.h, top, hgt - bottom, newest.y + newest.h / 2) };
  fitZoom = z;
  fitted = { ...camera };
  apply();
}

/** Zoom, keeping the given point of the view in place. */
function zoomBy(factor: number, px = view.clientWidth / 2, py = view.clientHeight / 2): void {
  agent.hold();
  const z = Math.max(0.15, Math.min(3, camera.z * factor));
  camera = { z, x: px - ((px - camera.x) * z) / camera.z, y: py - ((py - camera.y) * z) / camera.z };
  move();
}

view.addEventListener('wheel', (e) => {
  // In a low window these have more than fits, and scroll themselves.
  const box = (e.target as Element).closest('#help, #git');
  if (box && box.scrollHeight > box.clientHeight && !e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    // Pinch on a trackpad arrives as ctrl+wheel.
    const r = view.getBoundingClientRect();
    zoomBy(Math.exp(-e.deltaY * 0.008), e.clientX - r.left, e.clientY - r.top);
    return;
  } else {
    agent.hold();
    camera.x -= e.deltaX;
    camera.y -= e.deltaY;
  }
  move();
}, { passive: false });

/** Cards that are only painted become real when the pointer gets to them. */
function pointAt(e: PointerEvent): HTMLElement | undefined {
  if (!big.on) return undefined;
  const r = view.getBoundingClientRect();
  return big.point(e.clientX - r.left, e.clientY - r.top);
}
view.addEventListener('pointermove', (e) => {
  if (!drag && !(e.target as Element).closest('.card, button, #player, #help, #git')) pointAt(e);
});
// The Tab key reached a card outside the window, and the browser scrolled to it. Move the map instead.
view.addEventListener('scroll', () => {
  if (!view.scrollLeft && !view.scrollTop) return;
  camera.x -= view.scrollLeft;
  camera.y -= view.scrollTop;
  view.scrollTo(0, 0);
  apply();
});

let drag: { x: number; y: number; moved: boolean } | null = null;
view.addEventListener('pointerdown', (e) => {
  if (e.button === 0 && !(e.target as Element).closest('.card, button, #player, #help, #git')) drag = { x: e.clientX, y: e.clientY, moved: false };
});
window.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
  view.classList.add('dragging');
  agent.hold();
  camera.x += e.clientX - drag.x;
  camera.y += e.clientY - drag.y;
  drag = { x: e.clientX, y: e.clientY, moved: true };
  move();
});
window.addEventListener('pointerup', (e) => {
  if (drag && !drag.moved) {
    // A finger does not hover first, so what is under it may still be only painted.
    const painted = pointAt(e);
    if (painted) painted.click();
    else if (selected) select(null); // click on empty space
  }
  drag = null;
  view.classList.remove('dragging');
});

window.addEventListener('keydown', (e) => {
  // Typing in the chat must not zoom, replay or reset the map.
  if (e.target === search || chat.el.contains(e.target as Node)) return;
  if (review.isOpen()) {
    if (e.key === 'Escape' && !e.defaultPrevented) review.close();
    return; // the map is not to be seen
  }
  if (e.key === 'Escape' && !help.hidden) return toggleHelp(false);
  if (e.key === '?') return toggleHelp();
  if (e.key === ' ' && !(e.target as Element).closest?.('button, [role=button], input')) {
    e.preventDefault();
    play();
  } else if (e.key === 'Escape' && closeup && !selected) leaveCloseUp();
  else if (e.key === 'Escape') impactFor && !focus?.only ? showImpact(null) : selected && !(focus?.seeds.length === 1 && focus.seeds[0] === selected) ? select(null) : focus && setFocus(null);
  else if (e.key === 'f' && !e.metaKey && !e.ctrlKey) {
    agent.hold();
    fit();
  }
  else if (e.key === 'r' && !e.metaKey && !e.ctrlKey) reset();
  else if (e.key === '+' || e.key === '=') zoomBy(1.3);
  else if (e.key === '-') zoomBy(1 / 1.3);
  else if (e.key === '/') {
    e.preventDefault();
    search.focus();
  }
});

// ---------- search ----------

const find = () => (graph ? searchCards(graph.nodes, search.value) : []);
function pick(n: FlowNode): void {
  search.value = '';
  results.hidden = true;
  setFocus({ seeds: [n.id], title: n.label });
}
search.addEventListener('input', () => {
  const found = find();
  results.hidden = !search.value.trim();
  results.replaceChildren(
    ...(found.length
      ? found.map(({ node: n, by }) => h('button', { onmousedown: (e: Event) => e.preventDefault(), onclick: () => pick(n) }, h('i', { class: `dot ${n.lane}` }), nameOf(n), h('small', {}, by ?? n.group)))
      : [h('p', {}, 'Nothing found')]),
  );
});
search.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const [first] = find();
    if (first) pick(first.node);
  } else if (e.key === 'Escape') {
    search.value = '';
    results.hidden = true;
    search.blur();
  }
});
search.addEventListener('blur', () => (results.hidden = true));

// ---------- messages ----------

window.addEventListener('message', (event: MessageEvent<FlowToWebview>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'graph': {
      const first = !graph;
      if (first && saved.nav === undefined) showNav = !msg.graph.api;
      const old = graph;
      graph = msg.graph;
      chat.newGraph();
      failed = false;
      aiLinks = msg.aiLinks;
      // Most edits change nothing that is drawn: then keep the drawing (and the user's hover) as it is.
      // New code may have got its card only now, or a missing route became a real one.
      const next = closeWork.length ? closeUpOf(graph, closeWork) : null;
      const changes = !sameCloseUp(closeup, next);
      if (changes && agent.held()) agent.closeUpLater();
      if (changes && !agent.held() && !lookingElsewhere()) turnTo(next);
      else if (old && sameDrawing(old, graph)) {
        const moved = !samePlaces(old, graph);
        nodesById = nodesNow();
        drawNothing(); // its text also counts files
        drawStatus();
        if (impactFor) {
          // Which code a card runs can change without anything to see on it.
          impact = computeImpact();
          highlight(selected);
          drawActivity();
        }
        if (moved || impactFor) drawDetails();
        if (moved) agent.rendered();
      } else render(first || (!!closeup && !agent.held()));
      break;
    }
    case 'activity': {
      // Another prompt was picked, or a new one began: the old replay position means nothing there.
      if (msg.prompt?.at !== activity.prompt?.at || msg.label !== activity.label || msg.trail[0]?.path !== activity.trail[0]?.path) {
        if (msg.prompt?.at !== activity.prompt?.at || msg.label !== activity.label) tableStates = new Map();
        pause();
        replayAt = null;
      }
      activity = msg;
      if (impactFor?.kind === 'changes') {
        impact = computeImpact();
        highlight(null);
        drawDetails();
      }
      drawActivity();
      agent.onActivity(msg);
      drawStatus();
      break;
    }
    case 'impactFile':
      showImpact({ kind: 'file', file: msg.file });
      break;
    case 'lostCalls':
      lost = msg.calls;
      if (impactFor?.kind === 'lost') showImpact(lost.length ? impactFor : null);
      else drawStatus();
      break;
    case 'tested':
      tested = new Set(msg.screens);
      drawStatus();
      if (!impactFor) break;
      drawActivity(); // the words on the cards
      drawDetails();
      break;
    case 'failed':
      failed = true;
      drawStatus();
      break;
    case 'git': {
      const had = !git.el.hidden;
      git.update(msg.repos);
      uncommitted = new Set(msg.repos.flatMap((r) => r.uncommitted));
      if (selected) drawDetails();
      if (graph && replayAt !== null) drawPlayer();
      // The first view leaves room for it.
      if (had === git.el.hidden && untouched() && !closeup) fit();
      break;
    }
    case 'busy':
      busy = msg.text;
      aiBtn.disabled = !!busy;
      drawStatus();
      break;
    case 'chatChangeText':
      review.text(msg.text);
      break;
    default: // everything else is about the chat
      if (msg.type === 'chatChanges') {
        changed = msg.files;
        if (selected) drawDetails();
      }
      if (msg.type === 'chat' || msg.type === 'chatStatus') working = msg.status.busy;
      if (msg.type === 'chatChanges' || msg.type === 'chat' || msg.type === 'chatStatus') review.files(changed, working);
      chat.onMessage(msg);
      agent.onChat(msg);
      break;
  }
});

// A new window size: draw for it. The chat getting wider, narrower or hidden also changes the room of the map,
// but then only if the map was not moved since: the user may be looking at something, and it must stay where it is.
// Not when the details panel opens: the map must not jump on a click.
let room = '';
let newWindow = false;
let resizeTimer: number | undefined;
const untouched = () => !!fitted && fitted.x === camera.x && fitted.y === camera.y && fitted.z === camera.z;
function resized(): void {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    if (newWindow || untouched()) fitWindow();
    newWindow = false;
  }, 120);
}
/** Only the proportions of the window matter for the layout, and on a big map only roughly: it never fits anyway. */
function fitWindow(): void {
  const [w, hgt] = [view.clientWidth, view.clientHeight];
  if (scene && w === laidOutFor.w && hgt === laidOutFor.h) return;
  const change = (w / hgt) / (laidOutFor.w / laidOutFor.h);
  if (scene && big.on && change > 0.6 && change < 1.6) fit();
  else render(true);
}
window.addEventListener('resize', () => {
  newWindow = true;
  resized();
});
new ResizeObserver(() => {
  const next = `${mapWidth()} ${view.clientHeight}`;
  if (next === room) return;
  room = next;
  resized();
}).observe(view);

status.append('Reading the code…');
vscode.postMessage({ type: 'ready' });
