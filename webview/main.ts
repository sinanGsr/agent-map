import type { FileActivity, HostToWebview, TrailStep, WebviewToHost } from '../src/shared/messages';
import { isHidden } from '../src/model/hidden';
import { buildTree } from '../src/model/tree';
import { Floor2D } from './floor2d';
import { Graph3D } from './graph3d';
import { activityUpTo } from './replay';

type Mode = '3d' | '2d';
interface SavedState {
  mode?: Mode;
  follow?: boolean;
}

declare function acquireVsCodeApi(): {
  postMessage(msg: WebviewToHost): void;
  getState(): SavedState | undefined;
  setState(s: SavedState): void;
};

const vscode = acquireVsCodeApi();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas2d = $<HTMLCanvasElement>('canvas');
const canvas3d = $<HTMLCanvasElement>('canvas3d');
const labels = $<HTMLDivElement>('labels');
const tip = $<HTMLDivElement>('tip');
const status = $<HTMLSpanElement>('status');
const hiddenLink = $<HTMLAnchorElement>('hidden');
const playBtn = $<HTMLButtonElement>('play');
const scrub = $<HTMLInputElement>('scrub');
const stepNo = $<HTMLSpanElement>('stepno');
const followBtn = $<HTMLButtonElement>('follow');
const modeBtns = { '3d': $<HTMLButtonElement>('m3d'), '2d': $<HTMLButtonElement>('m2d') };

const floor = new Floor2D(canvas2d);
/** null when WebGL is not available: the 2D floor is then the only view. */
const graph = createGraph();
const saved = vscode.getState() ?? {};
let mode: Mode = graph && saved.mode !== '2d' ? '3d' : '2d';
if (graph) graph.follow = saved.follow ?? true;

// The host owns the truth (the file list); the webview derives tree and layout from it.
const files = new Map<string, number>();
let truncated = false;
let activity: Record<string, FileActivity> = {};
let trail: TrailStep[] = [];
let latest: string | null = null;
let running = false;
/** Folders/files the user hid (right-click > Hide from Map). Filtered here so the host stays simple. */
let hidden: string[] = [];
let activityLine = '';
/** Deleted files still get a (ghost) tile; this key tells when that set changes and the tree must rebuild. */
let ghostKey = '';
/** Replay position: null = live (follow the agent), else number of steps shown. */
let replayAt: number | null = null;
let playTimer: number | undefined;
let treeDirty = { '3d': true, '2d': true };

function createGraph(): Graph3D | null {
  try {
    const g = new Graph3D(canvas3d, labels, (path) => vscode.postMessage({ type: 'open', path }));
    g.start();
    return g;
  } catch (err) {
    console.warn('Agent Map: WebGL unavailable, using the 2D floor.', err);
    $<HTMLSpanElement>('modes').style.display = 'none';
    return null;
  }
}

// ---------- state → views ----------

function rebuild(): void {
  treeDirty = { '3d': true, '2d': true };
  pushTree();
  pushActivity(false);
}

/** Only the visible view is kept up to date; the other catches up when shown. */
function pushTree(): void {
  if (!treeDirty[mode]) return;
  treeDirty[mode] = false;
  const entries: { path: string; bytes: number }[] = [];
  for (const [path, bytes] of files) if (!isHidden(path, hidden)) entries.push({ path, bytes });
  for (const [path, state] of Object.entries(activity)) {
    if (state.state === 'deleted' && !files.has(path) && !isHidden(path, hidden)) entries.push({ path, bytes: 0 });
  }
  const tree = buildTree(entries);
  if (mode === '3d') graph?.setTree(tree);
  else floor.setTree(tree);
}

function pushActivity(animate: boolean): void {
  const visibleTrail = hidden.length ? trail.filter((s) => !isHidden(s.path, hidden)) : trail;
  const shown = replayAt ?? visibleTrail.length;
  const shownActivity = replayAt === null ? activity : activityUpTo(visibleTrail, shown);
  const shownLatest = replayAt === null ? latest : (visibleTrail[shown - 1]?.path ?? null);
  const visible = hidden.length
    ? Object.fromEntries(Object.entries(shownActivity).filter(([p]) => !isHidden(p, hidden)))
    : shownActivity;
  if (mode === '3d' && graph) graph.setActivity(visible, shownLatest, visibleTrail, shown, { animate, running });
  else floor.setActivity(visible, shownLatest);
  updateReplayUi(visibleTrail.length);
}

function ghosts(): string {
  return Object.keys(activity)
    .filter((p) => activity[p].state === 'deleted' && !files.has(p))
    .sort()
    .join('\n');
}

function updateStatus(): void {
  status.textContent =
    `${files.size.toLocaleString()} files${truncated ? ' (truncated)' : ''}` +
    (activityLine ? ` · ${activityLine}` : ' · no agent activity yet');
}

function setMode(next: Mode): void {
  if (!graph) next = '2d';
  mode = next;
  vscode.setState({ ...vscode.getState(), mode });
  document.body.dataset.mode = mode;
  modeBtns['3d'].classList.toggle('on', mode === '3d');
  modeBtns['2d'].classList.toggle('on', mode === '2d');
  tip.style.display = 'none';
  // The canvases just changed size (display none ↔ block): lay out for the new size first.
  if (mode === '3d') graph!.relayout();
  else floor.relayout();
  pushTree();
  pushActivity(false);
}

// ---------- replay ----------

function updateReplayUi(total: number): void {
  scrub.max = String(total);
  scrub.value = String(replayAt ?? total);
  scrub.disabled = total === 0;
  playBtn.disabled = total === 0;
  playBtn.textContent = playTimer !== undefined ? '❚❚' : '▶';
  stepNo.textContent = total === 0 ? '' : replayAt === null ? `live · ${total} steps` : `step ${replayAt} / ${total}`;
}

function stopPlay(): void {
  if (playTimer !== undefined) clearInterval(playTimer);
  playTimer = undefined;
}

function play(): void {
  if (playTimer !== undefined) {
    stopPlay();
    pushActivity(false);
    return;
  }
  const total = Number(scrub.max);
  if (total === 0) return;
  if (replayAt === null || replayAt >= total) replayAt = 0;
  // Whole replay in about 8 s, but never faster than ~3 steps a second so each hop is visible.
  const every = Math.max(330, Math.min(900, 8000 / total));
  playTimer = window.setInterval(() => {
    const t = Number(scrub.max);
    replayAt = (replayAt ?? 0) + 1;
    if (replayAt >= t) {
      replayAt = null; // caught up: back to live
      stopPlay();
    }
    pushActivity(true);
  }, every);
  pushActivity(false);
}

playBtn.addEventListener('click', play);
scrub.addEventListener('input', () => {
  stopPlay();
  const v = Number(scrub.value);
  replayAt = v >= Number(scrub.max) ? null : v;
  pushActivity(false);
});

followBtn.classList.toggle('on', graph?.follow ?? false);
followBtn.addEventListener('click', () => {
  if (!graph) return;
  graph.follow = !graph.follow;
  followBtn.classList.toggle('on', graph.follow);
  vscode.setState({ ...vscode.getState(), follow: graph.follow });
});
modeBtns['3d'].addEventListener('click', () => setMode('3d'));
modeBtns['2d'].addEventListener('click', () => setMode('2d'));

window.addEventListener('keydown', (e) => {
  // Inputs and buttons handle their own keys (Space on a focused button already clicks it).
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLButtonElement) return;
  if (e.key === 'Escape' && mode === '3d') graph?.overview(true);
  else if ((e.key === 'f' || e.key === 'F') && mode === '3d') graph?.fitWorkingSet();
  else if (e.key === ' ') {
    e.preventDefault();
    play();
  }
});

// ---------- host messages ----------

window.addEventListener('message', (event: MessageEvent<HostToWebview>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'files':
      files.clear();
      for (const [path, bytes] of msg.files) files.set(path, bytes);
      truncated = msg.truncated;
      ghostKey = ghosts();
      rebuild();
      updateStatus();
      break;
    case 'filesDelta':
      for (const path of msg.removed) files.delete(path);
      for (const [path, bytes] of msg.added) files.set(path, bytes);
      ghostKey = ghosts();
      rebuild();
      updateStatus();
      break;
    case 'activity': {
      const grew = msg.trail.length > trail.length && msg.trail[0]?.path === trail[0]?.path;
      activity = msg.files;
      latest = msg.latest;
      trail = msg.trail;
      running = msg.running;
      activityLine = msg.label ? `${msg.running ? '● ' : ''}${msg.label}: ${msg.summary}` : '';
      const key = ghosts();
      if (key !== ghostKey) {
        ghostKey = key;
        treeDirty = { '3d': true, '2d': true };
        pushTree();
      }
      // New steps of the same change set fly the probe; switching sets jumps.
      pushActivity(grew && replayAt === null);
      updateStatus();
      break;
    }
    case 'hidden':
      hidden = msg.paths;
      hiddenLink.textContent = `${hidden.length} hidden`;
      hiddenLink.style.display = hidden.length ? '' : 'none';
      if (files.size) rebuild();
      break;
    case 'active':
      floor.setActive(msg.path);
      graph?.setActive(msg.path);
      break;
  }
});

// ---------- pointer: tooltip, hover, context menu (both views) ----------

function view(): Pick<Floor2D, 'hitTest' | 'setHover' | 'activityOf'> {
  return mode === '3d' && graph ? graph : floor;
}

function onMove(e: MouseEvent, el: HTMLCanvasElement): void {
  if (e.buttons) {
    tip.style.display = 'none'; // orbiting
    return;
  }
  const hit = view().hitTest(e.offsetX, e.offsetY);
  view().setHover(hit && (mode === '3d' || !hit.isFolder) ? hit.path : null);
  el.style.cursor = hit && (hit.isFolder ? mode === '3d' : files.has(hit.path)) ? 'pointer' : 'default';
  if (hit) {
    const act = hit.isFolder ? undefined : view().activityOf(hit.path);
    tip.textContent =
      hit.path + (act ? ` · step ${act.step}: ${act.state}${act.lines ? `, ~${act.lines} lines` : ''}` : '');
    if (hit.isFolder && mode === '3d') tip.textContent += ' · click to fly in';
    tip.style.display = 'block';
    const x = Math.min(e.clientX + 12, window.innerWidth - tip.offsetWidth - 4);
    tip.style.left = `${Math.max(4, x)}px`;
    tip.style.top = `${e.clientY + 14}px`;
  } else {
    tip.style.display = 'none';
  }
}

// Right-click menu: VS Code reads `data-vscode-context` from the element under the cursor and
// shows the matching `webview/context` menu items from package.json. One canvas, so we update
// the attribute to describe whatever is under the pointer just before the menu opens.
function onContext(e: MouseEvent, el: HTMLCanvasElement): void {
  const hit = view().hitTest(e.offsetX, e.offsetY);
  const ctx: Record<string, unknown> = { preventDefaultContextMenuItems: true };
  if (hit) {
    ctx.agentMapPath = hit.path;
    ctx.agentMapIsFolder = hit.isFolder;
    const slash = hit.path.lastIndexOf('/');
    if (!hit.isFolder && slash > 0) ctx.agentMapFolder = hit.path.slice(0, slash);
  }
  el.dataset.vscodeContext = JSON.stringify(ctx);
}

for (const el of [canvas2d, canvas3d]) {
  el.addEventListener('mousemove', (e) => onMove(e, el));
  el.addEventListener('contextmenu', (e) => onContext(e, el));
  el.addEventListener('mouseleave', () => {
    tip.style.display = 'none';
    view().setHover(null);
  });
}

// 3D handles its own clicks (it must tell a click from an orbit drag); this is the 2D floor's.
canvas2d.addEventListener('click', (e) => {
  const hit = floor.hitTest(e.offsetX, e.offsetY);
  if (hit && !hit.isFolder && files.has(hit.path)) vscode.postMessage({ type: 'open', path: hit.path });
});

hiddenLink.addEventListener('click', (e) => {
  e.preventDefault();
  vscode.postMessage({ type: 'manageHidden' });
});

let resizeTimer: number | undefined;
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => (mode === '3d' && graph ? graph.relayout() : floor.relayout()), 100);
}).observe($('floor'));

document.body.dataset.mode = mode;
modeBtns['3d'].classList.toggle('on', mode === '3d');
modeBtns['2d'].classList.toggle('on', mode === '2d');
vscode.postMessage({ type: 'ready' });
