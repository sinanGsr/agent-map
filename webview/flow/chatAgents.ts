// The bar above the text box: the agents Claude started, each in the color of its cursor on the map.
// It only shows. The extension owns the list and sends all of it several times per second, so rows are kept and
// only what is different is written.
import type { ChatAgent } from '../../src/shared/chat';
import { icon } from './chatIcons';
import { fill, h } from './dom';

export interface ChatAgents {
  el: HTMLElement;
  agents(agents: ChatAgent[]): void;
  /** Claude is working. */
  busy(on: boolean): void;
}

// ---------- pure parts ----------

/** With more agents than this the bar starts as one line. */
const OPEN_MAX = 4;
const count = (n: number) => `${n} ${n === 1 ? 'agent' : 'agents'}`;
const having = (agents: ChatAgent[], status: ChatAgent['status']) => agents.filter((a) => a.status === status).length;

/** "2 agents working", "3 agents, 1 done", "3 agents done". */
export function agentsLine(agents: ChatAgent[]): string {
  const [done, failed] = [having(agents, 'done'), having(agents, 'failed')];
  if (!failed && !done) return `${count(agents.length)} working`;
  if (done === agents.length) return `${count(done)} done`;
  return [count(agents.length), done && `${done} done`, failed && `${failed} failed`].filter(Boolean).join(', ');
}

/** For the "Working…" line. */
export function workingWith(agents: ChatAgent[]): string {
  const n = having(agents, 'running');
  return n ? `Working… with ${count(n)}` : 'Working…';
}

/** The user's choice wins. Without one a short list is open, until all of the work is over. */
export function agentsOpen(choice: boolean | undefined, agents: ChatAgent[], busy: boolean): boolean {
  return choice ?? (agents.length <= OPEN_MAX && (busy || having(agents, 'running') > 0));
}

/** The usual kind of agent says nothing about this one. */
export const kindShown = (kind: string | undefined) => (kind && kind !== 'general-purpose' ? kind : '');

/** What a screen reader hears: that agents started, and that all are finished. Nothing in between. */
export function agentNews(said: 'start' | 'end' | null, agents: ChatAgent[]): 'start' | 'end' | null {
  if (having(agents, 'running')) return said === 'start' ? null : 'start';
  return said === 'start' && agents.length ? 'end' : null;
}

// ---------- the bar ----------

/** Agents are started one after the other: say how many there are once they all are. */
const SETTLE_MS = 800;
const STATE: Record<ChatAgent['status'], string> = { running: 'working', done: 'done', failed: 'failed' };

interface Row {
  el: HTMLElement;
  update(agent: ChatAgent): void;
}

const write = (el: HTMLElement, text: string) => {
  if (el.textContent !== text) el.textContent = text;
};

function createRow(): Row {
  const name = h('span', { class: 'c-name' });
  const kind = h('span', { class: 'c-kind' });
  const doing = h('span', { class: 'c-folder' });
  const state = h('span', { class: 'c-state', role: 'img' });
  const el = h('li', {}, h('i', { class: 'c-who' }), name, kind, doing, state);
  let status: ChatAgent['status'] | undefined;
  return {
    el,
    update(a) {
      if (el.dataset.agent !== String(a.color)) el.dataset.agent = String(a.color);
      const now = a.status === 'running' ? (a.doing ?? '') : '';
      write(name, a.name);
      write(kind, kindShown(a.kind));
      write(doing, now);
      const title = [a.name, kindShown(a.kind), now].filter(Boolean).join('\n');
      if (el.title !== title) el.title = title;
      if (status === a.status) return;
      status = a.status;
      state.className = `c-state ${status}`;
      state.setAttribute('aria-label', STATE[status]);
      fill(state, status === 'running' ? h('i', { class: 'c-dot running' }) : icon(status === 'done' ? 'check' : 'remove'));
    },
  };
}

export function createAgents(announce: (text: string) => void): ChatAgents {
  let agents: ChatAgent[] = [];
  let busy = false;
  /** Open or closed by the user; forgotten when the list is empty. */
  let choice: boolean | undefined;
  const rows = new Map<string, Row>();

  const list = h('ul', { id: 'c-agentlist' });
  const words = h('span', { class: 'c-changed' });
  const summary = h('button', { type: 'button', class: 'c-summary', 'aria-controls': 'c-agentlist', onclick: () => {
    choice = !agentsOpen(choice, agents, busy);
    draw();
  } }, icon('chevron'), words);
  const el = h('div', { class: 'c-agents', role: 'group', 'aria-label': 'Agents Claude started' }, summary, list);

  function draw(): void {
    el.hidden = !agents.length;
    const open = agentsOpen(choice, agents, busy);
    list.hidden = !open;
    summary.setAttribute('aria-expanded', String(open));
    write(words, agents.length ? agentsLine(agents) : '');
  }

  let said: 'start' | 'end' | null = null;
  let settle: ReturnType<typeof setTimeout> | undefined;
  function tell(): void {
    // A timer that runs is not started again: steps come all the time, and it would never get to speak.
    settle ??= setTimeout(() => {
      settle = undefined;
      const news = agentNews(said, agents);
      if (!news) return;
      said = news;
      announce(agentsLine(agents));
    }, SETTLE_MS);
  }

  draw();
  return {
    el,
    agents(next) {
      agents = next;
      if (!next.length) {
        choice = undefined;
        said = null;
      }
      const ids = new Set(next.map((a) => a.id));
      for (const [id, row] of rows) {
        if (ids.has(id)) continue;
        row.el.remove();
        rows.delete(id);
      }
      next.forEach((a, i) => {
        let row = rows.get(a.id);
        if (!row) rows.set(a.id, (row = createRow()));
        row.update(a);
        if (list.children[i] !== row.el) list.insertBefore(row.el, list.children[i] ?? null);
      });
      draw();
      if (agentNews(said, agents)) tell();
    },
    busy(on) {
      if (on === busy) return;
      busy = on;
      draw();
    },
  };
}
