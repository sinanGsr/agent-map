// The cursors of the agents Claude started: one each, in its own color and at its own pace. They never move
// the map: that follows Claude itself, or shows everything in a close-up. agent.ts lends its eyes (`look`, `tip`).
import type { ChatAgent } from '../../src/shared/chat';
import { AgentCursor, type Mood, type Pt } from './agentCursor';
import type { Camera } from './agentFollow';
import { AgentQueue, isEdit, type MapStep, type Turn } from './agentQueue';
import { crowd, newcomers, shortName } from './agentRoster';
import type { AgentTarget } from './agentTarget';
import { result, say, type Scenery } from './agentWords';
import { h } from './dom';
import type { Rect } from './layout';

/** Where a step is on the drawing. */
export interface Spot extends Scenery {
  rect: Rect;
  exact: boolean;
  /** The same for everything on one card. */
  key: string;
}

export interface TeamHost {
  camera(): Camera;
  size(): { w: number; h: number };
  look(s: MapStep): { target: AgentTarget; place: Spot | null; scenery: Scenery };
  tip(p: Spot, s: MapStep): Pt;
  area(p: Spot): Rect;
  mood(s: MapStep): Mood;
  typed(s: MapStep, t: AgentTarget, p: Spot | null): string | undefined;
  /** May draw the map anew; then `moved` and `settle` are called from in there. */
  closeUp(s: MapStep): void;
  /** Where Claude's own cursor is. */
  taken(): string | undefined;
  /** Something has to move: ask for frames. */
  run(): void;
}

interface Member {
  agent: ChatAgent;
  cursor: AgentCursor;
  queue: AgentQueue;
  step: MapStep | null;
  /** Its last step in a file: thinking happens there. */
  work: MapStep | null;
  place: Spot | null;
  timer?: number;
  /** It has said goodbye. */
  leaving?: number;
}

/** "Done" stays this long. */
const BYE = 2500;
const FADE = 450;

export function createTeam(host: TeamHost) {
  const el = h('div', { class: 'agent-team' });
  const members = new Map<string, Member>();
  let agents: ChatAgent[] = [];
  /** During a replay the map shows the past. */
  let paused = false;
  const now = () => performance.now();
  const each = (act: (m: Member) => void) => [...members.values()].forEach(act);

  function setAgents(next: ChatAgent[]): void {
    agents = next;
    const byId = new Map(next.map((a) => [a.id, a]));
    each((m) => {
      const a = byId.get(m.agent.id);
      if (!a) return remove(m);
      m.agent = a;
      if (a.status === 'running') stay(m);
      else pump(m);
    });
    recruit();
  }

  function recruit(): void {
    for (const agent of newcomers(agents, members.keys())) {
      const cursor = new AgentCursor(shortName(agent), agent.color);
      el.append(cursor.el);
      members.set(agent.id, { agent, cursor, queue: new AgentQueue(), step: null, work: null, place: null });
    }
  }

  function remove(m: Member): void {
    clearTimeout(m.timer);
    clearTimeout(m.leaving);
    m.cursor.hide();
    m.cursor.el.remove();
    members.delete(m.agent.id);
  }

  /** False: this agent has no cursor. */
  function push(s: MapStep): boolean {
    const m = members.get(s.agent!);
    if (!m) return false;
    m.queue.push(s);
    pump(m);
    return true;
  }

  function pump(m: Member): void {
    if (paused) return;
    clearTimeout(m.timer);
    for (let t = m.queue.next(now()); t; t = m.queue.next(now())) show(m, t);
    const wait = m.queue.wakeIn(now());
    if (wait !== undefined) m.timer = window.setTimeout(() => pump(m), wait + 5);
    else if (m.agent.status !== 'running') goodbye(m);
  }

  // ---------- coming and going ----------

  function goodbye(m: Member): void {
    if (m.leaving !== undefined) return;
    if (!m.cursor.visible) {
      remove(m);
      return recruit();
    }
    const ok = m.agent.status === 'done';
    m.cursor.say(ok ? 'Done' : 'That did not work', { tone: ok ? 'good' : 'bad' });
    m.cursor.ring(null);
    m.cursor.setMood('rest', null, 1);
    m.leaving = window.setTimeout(() => {
      m.cursor.leave();
      m.leaving = window.setTimeout(() => {
        remove(m);
        recruit();
        spread();
      }, FADE);
    }, BYE);
  }

  function stay(m: Member): void {
    clearTimeout(m.leaving);
    m.leaving = undefined;
  }

  // ---------- steps ----------

  function show(m: Member, t: Turn): void {
    const s = t.step;
    if (s.action === 'think' && m.agent.status !== 'running') return;
    stay(m);
    m.step = t.kind === 'start' ? { ...s, phase: 'start' } : s;
    if (s.file) m.work = m.step;
    // Before looking for the place: this may draw the map anew.
    if (isEdit(s) && !(t.kind === 'end' && m.queue.behind)) host.closeUp(m.step);
    if (t.kind === 'end') return finish(m, s);

    const { target, place, scenery } = host.look(m.step);
    const typed = host.typed(m.step, target, place);
    const words = say(m.step, target, place ?? scenery);
    // Without a place of its own (a command, a search) it stays where it was.
    if (place) go(m, place, t.kind === 'start' && !m.queue.behind ? 1 : 0.5);
    if (!m.cursor.visible) return;
    if (t.kind === 'update') m.cursor.correct(words, typed);
    else m.cursor.say(words, { typed, tone: s.action === 'wait' ? 'ask' : undefined });
    if (!place) m.cursor.setMood(host.mood(m.step), null, host.camera().z);
  }

  function finish(m: Member, s: MapStep): void {
    if (!m.cursor.visible) return;
    const good = s.ok !== false;
    if (good && isEdit(s)) m.cursor.ripple();
    const text = result(s);
    if (text) m.cursor.say(text, { tone: good ? 'good' : 'bad' });
    m.cursor.ring(null);
    m.cursor.setMood('idle', null, host.camera().z);
  }

  /** `pace`: 0 is at once. */
  function go(m: Member, place: Spot, pace: number): void {
    const s = m.step!;
    const c = m.cursor;
    m.place = place;
    const to = host.tip(place, s);
    const z = host.camera().z;
    const ms = c.visible && !c.leaving ? AgentCursor.duration(Math.hypot(to.x - c.at.x, to.y - c.at.y) * z, pace < 1) : 0;
    c.show();
    c.ring(null);
    c.goTo(to, pace ? ms : 0, () => {
      if (place.exact && s.phase === 'start') c.ring(place.rect);
      c.setMood(m.leaving === undefined ? host.mood(s) : 'rest', host.area(place), host.camera().z);
    });
    spread();
    c.sync(host.camera(), host.size());
    host.run();
  }

  /** Cursors on one card stand side by side. */
  function spread(): void {
    const all = [...members.values()].filter((m) => m.cursor.visible);
    crowd(all.map((m) => m.place?.key), host.taken()).forEach((n, i) => all[i].cursor.stack(n));
    sync();
  }

  // ---------- the map was drawn anew ----------

  /** Everybody to the place their work has now. `glide`: the map turned under them, and they fly there from where they were. */
  function settle(glide: boolean): void {
    if (paused) return;
    each((m) => {
      if (!m.step) return;
      const { place } = m.work ? host.look(m.work) : { place: null };
      if (place) return go(m, place, glide ? 1 : 0);
      // Its card is not in this drawing: pointing at something else would be wrong.
      m.place = null;
      m.cursor.leave();
    });
    spread();
  }

  /** Keep them where they are on the screen, although the map under them is another one. */
  function moved(from: Camera, to: Camera): void {
    each(({ cursor: c }) => c.goTo({ x: (c.at.x * from.z + from.x - to.x) / to.z, y: (c.at.y * from.z + from.y - to.y) / to.z }, 0, () => {}));
  }

  function pause(): void {
    if (paused) return;
    paused = true;
    each((m) => {
      clearTimeout(m.timer);
      m.cursor.hide();
    });
  }
  function resume(): void {
    if (!paused) return;
    paused = false;
    settle(false);
    each(pump);
  }

  const sync = () => each((m) => m.cursor.sync(host.camera(), host.size()));

  return {
    el, setAgents, push, settle, moved, spread, pause, resume, sync,
    clear: () => each(remove),
    step: (t: number) => each((m) => m.cursor.step(t)),
    gliding: () => [...members.values()].some((m) => m.cursor.gliding),
    /** Several are at work, so the map belongs to nobody alone. */
    working: () => agents.some((a) => a.status === 'running'),
  };
}
