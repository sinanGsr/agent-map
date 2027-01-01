// The AI agent on the map: takes what Claude Code reports, decides what to show next, and moves cursor,
// popups and map. Everything is computed here from messages that arrive anyway: it costs no tokens.
import type { AgentStep, ChatToWebview } from '../../src/shared/chat';
import type { FlowGraph, FlowNode, WireItem } from '../../src/shared/flow';
import { AgentCursor, popIn, type Mood, type Pt } from './agentCursor';
import { cameraFor, Follower, type Camera } from './agentFollow';
import { AgentQueue, isEdit, type MapStep, type Turn } from './agentQueue';
import { WorkLog } from './agentWork';
import { freshItems, targetOf, type AgentTarget } from './agentTarget';
import { TrailFeed, type Recorded } from './agentTrail';
import { createTeam, type Spot } from './agentTeam';
import { nameOfPiece, result, say, type Scenery } from './agentWords';
import { h } from './dom';
import type { Card, Rect, Scene } from './layout';

export interface AgentHost {
  view: HTMLElement;
  graph(): FlowGraph | null;
  scene(): Scene | null;
  nodeOf(id: string): FlowNode | undefined;
  cardOf(id: string): Card | undefined;
  cardEl(id: string): HTMLElement | undefined;
  camera(): Camera;
  /** Move the map. The host calls `sync` in the frame that shows it. */
  setCamera(c: Camera): void;
  /** Draw only these edits and what they are connected to; null: the normal map again. True: it was drawn anew. */
  closeUp(work: MapStep[] | null): boolean;
  closeUpOn(): boolean;
  /** Card of a file that has one only in the close-up. */
  fileCard(file: string): string | undefined;
  /** Leave the replay: something new is happening. */
  live(): void;
  follow: boolean;
  saveFollow(on: boolean): void;
}

/** Where a step is on the drawing. `rect`: the part to point at. `exact`: that is a piece of the screen. */
interface Place extends Spot {
  card: Card | null;
}

/** A piece that was not on the screen before the edit. */
interface Fresh {
  id: string;
  item: number;
  added: boolean;
}

/** After "Done" the cursor stays this long. */
const REST = 4000;
/** The recording of a chat turn arrives a little after the turn itself. */
const ECHO = 3000;
/** A new drawing this long after an edit is still about that edit. */
const FRESH_FOR = 30_000;

export function createAgent(host: AgentHost) {
  const cursor = new AgentCursor();
  const queue = new AgentQueue();
  const feed = new TrailFeed();
  const follower = new Follower();
  const log = new WorkLog();
  /** The user went back to the whole map: it stays that way until this work is done. */
  let dismissed = false;
  /** `done` was shown. The next step belongs to other work. */
  let over = false;
  /** The host is drawing because of a step that is just beginning: that step says where to go. */
  let swapping = false;
  let follow = host.follow;
  const followBtn = h('button', { id: 'follow', hidden: true, onclick: () => setFollow(!follow) });

  let size = { w: host.view.clientWidth, h: host.view.clientHeight };
  // The chat panel can take room without a window resize. Only the limits of the pointer change then.
  new ResizeObserver(() => {
    size = { w: host.view.clientWidth, h: host.view.clientHeight };
    sync();
  }).observe(host.view);

  /** The step on the map now, and where. */
  let step: MapStep | null = null;
  let target: AgentTarget = { nodes: [] };
  /** The last target the pointer went to: thinking happens where the work was. */
  let lastTarget: AgentTarget = { nodes: [] };
  /** The last live step in a file, to come back to after a replay. */
  let work: MapStep | null = null;
  let place: Place | null = null;
  /** The last step in a file that was shown, of Claude or of an agent it started. */
  let latest: MapStep | null = null;
  /** What Claude's cursor points at, also while it thinks. */
  let mainSpot: string | undefined;
  /** A chat turn is running: its steps lead, the recording of the same work is ignored. */
  let turn = false;
  /** This turn has shown something. Its first step ends a replay; later the user may start one again. */
  let stepped = false;
  let echoUntil = 0;
  let replaying: string | null = null;
  /** Screens changed lately, with their pieces before the change. */
  const edited = new Map<string, { wire: WireItem[]; at: number }>();
  /** Measuring makes the browser lay out: once per piece and drawing is enough. */
  const measured = new Map<string, Rect | null>();
  let frame = 0;
  let timer: number | undefined;
  let restTimer: number | undefined;
  let lateTimer: number | undefined;

  const now = () => performance.now();
  const sync = () => {
    cursor.sync(host.camera(), size);
    team.sync();
  };
  const team = createTeam({
    camera: host.camera,
    size: () => size,
    look(s) {
      const t = targetFor(s);
      noteEdited(s, t);
      return { target: t, place: placeOf(t), scenery: scenery(t) };
    },
    tip: (p, s) => tip(p as Place, s),
    area: (p) => workArea(p as Place),
    mood: (s) => moodOf(s),
    typed: (s, t, p) => typed(s, t, p),
    closeUp: (s) => void closeUpOfTeam(s),
    taken: () => (cursor.visible ? mainSpot : undefined),
    run: () => run(),
  });

  // ---------- input ----------

  function onChat(msg: ChatToWebview): void {
    if (msg.type === 'agentStep') return onStep(msg.step);
    if (msg.type === 'chatAgents') return team.setAgents(msg.agents);
    // Stopped, crashed or cleared: no 'done' may come, and the cursor must not wait for it.
    if (msg.type !== 'chat' && msg.type !== 'chatStatus') return;
    if (msg.status.busy) turn = true;
    else if (turn) onStep({ id: 'over', phase: 'end', action: 'done' });
  }

  function onStep(s: AgentStep): void {
    if (s.action === 'done') {
      if (!turn) return;
      turn = stepped = false;
      echoUntil = now() + ECHO;
    } else if (!stepped) {
      turn = stepped = true;
      if (replaying !== null) host.live();
    }
    log.note(s);
    if (!s.agent) {
      queue.push(s);
      pump();
    } else if (!team.push(s) && isEdit(s)) closeUpOfTeam(s); // one too many for a cursor: the change is shown all the same
    // Denied or failed. The cursor may be elsewhere by now, but the picture must not go on claiming that change.
    if (isEdit(s) && s.phase === 'end' && s.ok === false && host.closeUpOn()) catchUp();
  }

  function onActivity(a: Recorded): void {
    const steps = feed.take(a, turn || now() < echoUntil);
    for (const s of steps) {
      log.note(s);
      queue.push(s);
    }
    if (steps.length) pump();
  }

  /** Replay shows exactly the step it is at: no queue, no waiting. */
  function replay(at: number, s: MapStep | null): void {
    clearTimeout(timer);
    const key = `${at} ${s?.file ?? ''}`;
    if (replaying === key) return;
    replaying = key;
    team.pause();
    if (s) begin(s, true);
    else cursor.hide();
  }

  function endReplay(): void {
    if (replaying === null) return;
    replaying = null;
    team.resume();
    const c = queue.current?.step;
    if (c && c.action !== 'done') {
      // Thinking has no place of its own: first back to where the work was.
      if (!c.file && work) {
        aim(work);
        if (place) cursor.at = tip(place, work);
      }
      begin(c, true);
    } else cursor.leave();
    pump();
  }

  function pump(): void {
    if (replaying !== null) return;
    clearTimeout(timer);
    for (let t = queue.next(now()); t; t = queue.next(now())) show(t);
    const wait = queue.wakeIn(now());
    if (wait !== undefined) timer = window.setTimeout(pump, wait + 5);
  }

  // ---------- showing a step ----------

  function show(t: Turn): void {
    if (t.kind === 'start') begin(t.step, queue.behind);
    else if (t.kind === 'update') update(t.step);
    else finish(t.step);
  }

  function begin(given: MapStep, hurry: boolean): void {
    clearTimeout(restTimer);
    if (given.action === 'done' && !cursor.visible) return endCloseUp();
    if (over) endCloseUp();
    // It may be over already, but the user sees it only now.
    const s: MapStep = given.action === 'done' ? given : { ...given, phase: 'start' };
    step = s;
    if (s.file && replaying === null) work = latest = s;
    closeUp(s);
    aim(s);
    const first = !cursor.visible;
    if (first) {
      // No flight from the corner: it appears where the work is, or in the middle of what the user sees.
      const cam = host.camera();
      cursor.at = place ? tip(place, s) : { x: (size.w / 2 - cam.x) / cam.z, y: (size.h / 2 - cam.y) / cam.z };
    }
    cursor.show();
    if (followBtn.hidden) setFollow(follow);
    cursor.say(say(s, target, place ?? scenery()), { typed: typed(s, target, place), tone: s.action === 'wait' ? 'ask' : s.action === 'done' ? 'good' : undefined });
    if (s.action === 'done') {
      over = true;
      restTimer = window.setTimeout(rest, REST);
    }
    go(hurry);
  }

  /** The work was over for a moment: back to the normal map, but not out of the user's hand. */
  function rest(): void {
    if (host.closeUpOn() && follower.held(now())) return void (restTimer = window.setTimeout(rest, 1000));
    endCloseUp();
    team.clear();
    cursor.leave();
  }

  /** The new text, only next to the screen it is on. A question is not the place to act out the change. */
  const typed = (s: MapStep, t: AgentTarget, p: Scenery | null) => (s.action === 'edit' && p && !p.box ? t.typed : undefined);

  /** The same step, but now it is known what it is about. */
  function update(s: MapStep): void {
    step = s;
    const old = place?.rect;
    const redrawn = closeUp(s);
    aim(s);
    cursor.correct(say(s, target, place ?? scenery()), typed(s, target, place));
    // Drawing anew ends the flight, wherever the pointer was.
    if (place && (redrawn || !old || old.x !== place.rect.x || old.y !== place.rect.y)) go(queue.behind);
  }

  function finish(s: MapStep): void {
    step = s;
    // Not while the next step waits: that one draws anew in a moment.
    if (!queue.behind && closeUp(s)) {
      aim(s);
      if (place) cursor.goTo(tip(place, s), 0, () => {});
    }
    const text = result(s);
    const good = s.ok !== false;
    if (good && (s.action === 'edit' || s.action === 'create')) cursor.ripple();
    if (text) cursor.say(text, { tone: good ? 'good' : 'bad' });
    cursor.ring(null);
    cursor.setMood('idle', null, host.camera().z);
  }

  // ---------- the close-up ----------

  /** Show the edits up to this one, instead of the whole map. True: the map was drawn anew. */
  function closeUp(s: MapStep): boolean {
    if (replaying !== null || !isEdit(s)) return false;
    // The chat first tells only the file, and a moment later the change. Until then it could be any route in it.
    if (s.phase === 'start' && s.before === undefined && s.after === undefined && !s.id.startsWith('trail-')) return false;
    const edits = log.upTo(s);
    if (!follow || dismissed) return false;
    if (follower.held(now())) {
      closeUpLater();
      return false;
    }
    return swap(() => host.closeUp(edits));
  }

  /** An agent Claude started changed something. Claude's own cursor did not do it, and only finds its place again. */
  function closeUpOfTeam(s: MapStep): void {
    latest = s;
    if (!closeUp(s) || !cursor.visible || !step) return;
    aimAgain();
    if (place) go(false);
  }

  /** The user has the map in hand: catch up as soon as they let go. */
  function closeUpLater(): void {
    clearTimeout(lateTimer);
    lateTimer = window.setTimeout(() => {
      if (!step || over) return;
      if (follower.held(now())) return closeUpLater();
      if (catchUp()) go(false);
    }, 500);
  }

  /** Show all edits so far, whatever the cursor is doing. True: the map was drawn anew. */
  function catchUp(): boolean {
    if (!latest || !step || dismissed || !follow || replaying !== null) return false;
    if (!swap(() => host.closeUp(log.upTo(latest!)))) return false;
    aimAgain();
    return true;
  }

  /** This work is over: the normal map again. */
  function endCloseUp(): void {
    over = dismissed = false;
    clearTimeout(lateTimer);
    log.finish();
    host.closeUp(null);
  }

  /** The map changes under the pointer, but the pointer stays where the user sees it, and flies from there. */
  function swap(draw: () => boolean): boolean {
    const [cam, at] = [host.camera(), cursor.at];
    swapping = true;
    const drawn = draw();
    swapping = false;
    if (!drawn) return false;
    const c = host.camera();
    follower.stop();
    cursor.goTo({ x: (at.x * cam.z + cam.x - c.x) / c.z, y: (at.y * cam.z + cam.y - c.y) / c.z }, 0, () => {});
    mainSpot = undefined;
    team.moved(cam, c);
    team.settle(true);
    return true;
  }

  /** The user wants the whole map. */
  function dismiss(): void {
    dismissed = true;
  }

  /** Work out target and place. A step that is nowhere on the map leaves the cursor where it is. */
  function aim(s: MapStep): void {
    target = targetFor(s);
    place = placeOf(target);
    if (place) lastTarget = target;
    noteEdited(s, target);
  }

  function targetFor(s: MapStep): AgentTarget {
    const g = host.graph();
    if (!g || !s.file) return { nodes: [] };
    const own = host.fileCard(s.file);
    return own ? { nodes: [own] } : targetOf(g, s);
  }

  /** Remember the screens as they are now, to see later what is new on them. */
  function noteEdited(s: MapStep, t: AgentTarget): void {
    if (s.action !== 'edit') return;
    for (const id of t.nodes) {
      const n = host.nodeOf(id);
      if (n?.lane === 'fe') edited.set(id, { wire: edited.get(id)?.wire ?? n.wire ?? [], at: now() });
    }
  }

  /** Name for the popup when there is nothing to point at. */
  function scenery(t = target): Scenery {
    const node = t.nodes.length === 1 ? host.nodeOf(t.nodes[0]) : undefined;
    // In a close-up most of the map is out of view, and that is no news.
    return { node, away: t.nodes.length > 0 && !host.closeUpOn() };
  }

  function go(hurry: boolean): void {
    const s = step!;
    cursor.ring(null);
    const cam = host.camera();
    const to = place ? tip(place, s) : cursor.at;
    const next = place ? framing(place, s) : null;
    const ms = AgentCursor.duration(Math.hypot(to.x - cursor.at.x, to.y - cursor.at.y) * cam.z, hurry);
    // The hand arrives with the map or a little earlier, never at a place that still slides.
    if (next) follower.fly(cam, next, AgentCursor.duration(400, hurry));
    else follower.stop();
    const here = place;
    if (here) mainSpot = here.key;
    team.spread();
    cursor.goTo(to, ms, () => {
      if (here?.exact) cursor.ring(here.rect);
      cursor.setMood(moodOf(s), here ? workArea(here) : null, (next ?? cam).z);
    });
    sync();
    run();
  }

  const moodOf = (s: MapStep): Mood =>
    s.action === 'wait' ? 'wait' : s.action === 'done' ? 'rest' : s.phase === 'end' ? 'idle' : s.action === 'edit' || s.action === 'create' ? 'edit' : s.action === 'read' ? 'read' : 'idle';

  // ---------- where ----------

  function placeOf(t: AgentTarget): Place | null {
    const scene = host.scene();
    const seen = t.nodes.filter((id) => host.cardOf(id));
    if (!scene || !seen.length) return null;
    // Several candidates: only the box they share is certain.
    if (seen.length > 1 && t.item === undefined && !scene.fold) {
      const box = scene.boxes.find((b) => seen.every((id) => b.members.some((n) => n.id === id)));
      if (box) return { rect: { x: box.x, y: box.y, w: Math.min(box.w, 180), h: 30 }, card: null, exact: false, key: `box ${box.x} ${box.y}` };
    }
    const card = host.cardOf(seen[0])!;
    const node = t.nodes.length === 1 || t.item !== undefined ? host.nodeOf(seen[0]) : undefined;
    const piece = t.item !== undefined && seen[0] === t.nodes[0] && card.node ? measure(card, t.item) : null;
    return { rect: piece ?? card, card, key: card.id, exact: !!piece, node, box: card.members && card.title };
  }

  /** A piece of the drawn screen, in map coordinates. null: it did not fit on the drawing. */
  function measure(card: Card, item: number): Rect | null {
    const key = `${card.id} ${item}`;
    const known = measured.get(key);
    if (known !== undefined) return known;
    const root = host.cardEl(card.id);
    const el = root?.querySelector<HTMLElement>(`[data-index="${item}"]`);
    let r: Rect | null = null;
    if (root && el?.offsetHeight) {
      r = { x: card.x, y: card.y, w: el.offsetWidth, h: el.offsetHeight };
      for (let at: HTMLElement | null = el; at && at !== root; at = at.offsetParent as HTMLElement | null) {
        r.x += at.offsetLeft;
        r.y += at.offsetTop;
        const up = at.offsetParent;
        if (up) (r.x += up.clientLeft), (r.y += up.clientTop);
      }
      // Cut off at the bottom of the drawn device: pointing there would be pointing at nothing.
      if (r.y + r.h > card.y + card.h || r.y < card.y) r = null;
    }
    measured.set(key, r);
    return r;
  }

  const isScreen = (p: Place) => p.card?.node?.lane === 'fe';
  /** On a screen the drawing starts below the name. */
  const workArea = (p: Place): Rect => (!p.exact && isScreen(p) ? { x: p.rect.x, y: p.rect.y + 44, w: p.rect.w, h: p.rect.h - 52 } : p.rect);

  /** Where the tip goes: on the thing, but not on its text. */
  function tip(p: Place, s: MapStep): Pt {
    const r = workArea(p);
    if (!p.exact && isScreen(p)) return { x: r.x + r.w * 0.62, y: r.y + r.h * (s.action === 'read' ? 0.12 : 0.45) };
    // Beside the code or the columns, not on them.
    if (host.closeUpOn() && !p.exact) return { x: r.x + r.w * 0.97, y: r.y + r.h * 0.6 };
    return { x: r.x + r.w * 0.78, y: r.y + r.h * 0.62 };
  }

  // ---------- the map follows ----------

  function framing(p: Place, s: MapStep): Camera | null {
    if (follower.held(now()) || (!follow && replaying === null)) return null;
    const card = p.card ?? p.rect;
    if (host.closeUpOn()) {
      // Several agents: everything was fitted in, and the map belongs to nobody alone.
      if (team.working()) return null;
      // It is large already. Only a close-up that does not fit in the window has to move.
      const cam = host.camera();
      const [l, t] = [card.x * cam.z + cam.x, card.y * cam.z + cam.y];
      const inside = l >= 0 && t >= 0 && l + card.w * cam.z <= size.w && t + card.h * cam.z <= size.h;
      return inside ? null : cameraFor(cam, size, card, 0);
    }
    const fits = Math.min((size.w - 80) / card.w, (size.h - 60) / card.h);
    const editing = s.action === 'edit' || s.action === 'create';
    // Close enough to recognise the pieces of a screen; a route or table only has to be readable.
    const want = !follow || p.card?.members ? 0 : !editing ? 0.45 : !isScreen(p) ? 0.75 : p.exact ? 1.4 : 1.2;
    // A low view cannot show a whole phone and its parts at once. The part matters more.
    const zoom = Math.min(want, Math.max(fits, p.exact ? 1.1 : 0.5));
    const cam = host.camera();
    const z = Math.max(cam.z, zoom);
    return cameraFor(cam, size, p.exact && card.h * z > size.h - 100 ? p.rect : card, zoom);
  }

  function setFollow(on: boolean): void {
    if (on !== follow) host.saveFollow(on);
    const turnedOn = on && !follow;
    follow = on;
    followBtn.hidden = false;
    followBtn.textContent = on ? 'Following AI agent' : 'Follow AI agent';
    followBtn.title = on ? 'The map moves with the AI agent. Click to stop' : 'Move the map with the AI agent';
    followBtn.setAttribute('aria-pressed', String(on));
    if (!on) {
      follower.stop();
      host.closeUp(null); // also when it is not on yet: a scan must not bring it
    }
    if (!turnedOn || !step || !cursor.visible) return;
    follower.hold(-Infinity); // asked for: the last drag does not count any more
    dismissed = false;
    if (!over) catchUp();
    if (!place) return;
    go(false);
  }

  /** The user moved the map: hands off for a while. */
  const hold = () => follower.hold(now());

  // ---------- frames, only while something moves ----------

  function run(): void {
    if (!frame && (cursor.gliding || team.gliding() || follower.flying)) frame = requestAnimationFrame(tick);
  }
  function tick(t: number): void {
    frame = 0;
    cursor.step(t);
    team.step(t);
    const cam = follower.step(t);
    // The host draws map and cursor together in its own frame, or the cursor would swim on the map.
    if (cam) host.setCamera(cam);
    else sync();
    run();
  }

  // ---------- a new drawing ----------

  /** After the map was drawn again: other places, maybe other pieces on the screens. */
  function rendered(refit = false): void {
    measured.clear();
    if (refit) follower.stop(); // it was on its way to a place on the old map
    if (swapping) return;
    const fresh = popFresh();
    if (!cursor.visible || !step) return team.settle(false);
    cursor.ring(null);
    // No flight: the same thing is only drawn somewhere else.
    aimAgain();
    if (place) cursor.goTo(tip(place, step), 0, () => {});
    mainSpot = place?.key;
    team.settle(false);
    // With agents at work the new piece is most likely theirs, and their own cursor is there.
    if (fresh && !team.working() && !queue.behind && (step.phase === 'end' || step.action === 'think')) return visit(fresh);
    if (place) {
      if (place.exact && step.phase === 'start') cursor.ring(place.rect);
      cursor.setMood(moodOf(step), workArea(place), host.camera().z);
    }
    sync();
  }

  function aimAgain(): void {
    // Also when it was nowhere before: a new table gets its card with this scan.
    if (step!.file) target = targetFor(step!);
    const t = target.nodes.length ? target : lastTarget;
    const { item, piece } = t;
    const now = item === undefined ? undefined : host.nodeOf(t.nodes[0])?.wire?.[item];
    // The pieces may have moved: rather the whole card than the wrong button.
    place = placeOf(now && now.kind === piece?.kind && now.label === piece.label ? t : { nodes: t.nodes });
    // Thinking has no place, and the card of the last edit may be new.
    if (place || !work || !host.closeUpOn()) return;
    lastTarget = target = targetFor(work);
    place = placeOf(target);
  }

  /** Pieces that are new on the screens worked on come in one after the other. Returns the first. */
  function popFresh(): Fresh | null {
    let first: Fresh | null = null;
    for (const [id, was] of edited) {
      if (now() - was.at > FRESH_FOR) {
        edited.delete(id);
        continue;
      }
      const wire = host.nodeOf(id)?.wire ?? [];
      const items = freshItems(was.wire, wire);
      if (!items.length) continue;
      const added = wire.length > was.wire.length;
      was.wire = wire;
      const el = host.cardEl(id);
      items.slice(0, 8).forEach((item, i) => {
        const piece = el?.querySelector(`[data-index="${item}"]`);
        if (piece) popIn(piece, i * 90);
      });
      first ??= el ? { id, item: items[0], added } : null;
    }
    return first;
  }

  /** Show the result of an edit, now that the map knows it. */
  function visit(f: Fresh): void {
    const piece = host.nodeOf(f.id)!.wire![f.item];
    lastTarget = target = { nodes: [f.id], item: f.item, piece };
    place = placeOf(target);
    if (!place) return;
    cursor.say(`${f.added ? 'New' : 'Changed'} ${nameOfPiece(piece)}`, { tone: 'good' });
    go(false);
  }

  return { layers: [team.el, cursor.el, followBtn], busy: () => turn, held: () => follower.held(now()), onChat, onActivity, replay, endReplay, hold, dismiss, closeUpLater, sync, rendered };
}
