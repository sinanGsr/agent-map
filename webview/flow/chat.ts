// The chat under the map. It only shows and sends; the conversation itself lives in the extension.
// Here: the frame (height, collapse, "Working…") and the messages. See chatList.ts and chatComposer.ts.
import type { ChatFromWebview, ChatStatus, ChatToWebview } from '../../src/shared/chat';
import { createComposer } from './chatComposer';
import { createDrop } from './chatDrop';
import { icon } from './chatIcons';
import { createList } from './chatList';
import { chatHeight, collapses, elapsed, maxHeight } from './chatModel';
import { fill, h } from './dom';

export interface ChatSaved {
  /** Text typed but not sent. */
  draft?: string;
  height?: number;
  collapsed?: boolean;
}

export interface ChatHost {
  post(msg: ChatFromWebview): void;
  /** Open a file of the map in the editor, after a click on its name. */
  open(file: string): void;
  saved: ChatSaved;
  save(state: ChatSaved): void;
}

export interface Chat {
  el: HTMLElement;
  onMessage(msg: ChatToWebview): void;
}

const KEY_STEP = 24;

export function createChat(host: ChatHost): Chat {
  const saved: ChatSaved = { ...host.saved };
  const save = (change: ChatSaved) => host.save({ ...Object.assign(saved, change) });
  let status: ChatStatus = { busy: false, mode: 'settings', model: '', effort: '' };

  // ---------- parts ----------

  const spoken = h('div', { class: 'c-sr', role: 'status', 'aria-live': 'polite' });
  const list = createList({
    post: host.post,
    open: host.open,
    announce: (text) => (spoken.textContent = text),
    focusLost: () => composer.focus(),
    changed: (question) => {
      // Claude stands still until this is answered, so it must not stay hidden.
      if (question && saved.collapsed) save({ collapsed: false });
      layout();
      drawWorking();
    },
  });
  const fresh = h('button', { type: 'button', class: 'c-tool', title: 'New chat', 'aria-label': 'New chat', onclick: () => {
    save({ collapsed: false });
    host.post({ type: 'chatNew' });
    composer.focus();
  } }, icon('add'));
  const fold = h('button', { type: 'button', class: 'c-tool c-fold', onclick: () => collapse(!saved.collapsed) }, icon('fold'));
  const composer = createComposer({
    post(msg) {
      if (msg.type === 'chatResume') save({ collapsed: false });
      host.post(msg);
      if (msg.type === 'chatSend') list.toBottom();
    },
    sent: () => list.prompts(),
    draft: (draft) => save({ draft }),
  }, saved.draft ?? '');
  const title = h('span', { class: 'c-title' });
  const head = h('div', { class: 'c-head' }, title, composer.history, fresh, fold);
  const drop = createDrop({ files: composer.drop, uris: (uris) => host.post({ type: 'chatDropped', uris }) });
  const working = h('div', { class: 'c-working' });
  const handle = h('div', { class: 'c-handle', role: 'separator', tabindex: 0, 'aria-orientation': 'horizontal', 'aria-label': 'Resize the chat', title: 'Drag to resize, double-click to collapse' });
  const foot = h('div', { class: 'c-foot' }, h('div', { class: 'c-col' }, working, composer.el));
  const el = h('section', { id: 'chat', 'aria-label': 'Chat with Claude Code' }, handle, head, list.el, foot, spoken, drop);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing && status.busy) host.post({ type: 'chatStop' });
  });

  // ---------- height ----------

  /** An empty conversation shows only the composer: the map keeps its room. */
  function layout(): void {
    const empty = list.empty();
    const closed = empty || !!saved.collapsed;
    const fixed = foot.offsetHeight + head.offsetHeight;
    const height = chatHeight(saved.height, window.innerHeight, fixed);
    title.textContent = list.prompts()[0]?.replace(/\s+/g, ' ') ?? 'Chat with your Claude Code';
    list.el.hidden = closed;
    el.style.height = closed ? 'auto' : `${height}px`;
    handle.hidden = fresh.hidden = fold.hidden = empty;
    fold.classList.toggle('up', closed);
    fold.title = closed ? 'Show the conversation' : 'Hide the conversation';
    fold.setAttribute('aria-label', fold.title);
    fold.setAttribute('aria-expanded', String(!closed));
    handle.setAttribute('aria-valuemin', String(fixed));
    handle.setAttribute('aria-valuemax', String(maxHeight(window.innerHeight)));
    handle.setAttribute('aria-valuenow', String(closed ? fixed : height));
  }
  const collapse = (collapsed: boolean) => {
    save({ collapsed });
    layout();
  };
  function resize(height: number): void {
    if (collapses(height, foot.offsetHeight + head.offsetHeight)) saved.collapsed = true; // the height from before comes back later
    else {
      saved.collapsed = false;
      saved.height = Math.min(Math.round(height), maxHeight(window.innerHeight));
    }
    layout();
  }
  handle.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    const from = { y: e.clientY, height: el.offsetHeight };
    handle.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      if (m.clientY !== from.y || handle.classList.contains('on')) {
        handle.classList.add('on');
        resize(from.height + from.y - m.clientY);
      }
    };
    handle.addEventListener('pointermove', move);
    // Also fires when the pointer is cancelled.
    handle.addEventListener('lostpointercapture', () => {
      handle.removeEventListener('pointermove', move);
      handle.classList.remove('on');
      save({});
    }, { once: true });
  });
  handle.addEventListener('dblclick', () => collapse(!saved.collapsed));
  handle.addEventListener('keydown', (e) => {
    const step = { ArrowUp: KEY_STEP, ArrowDown: -KEY_STEP }[e.key];
    if (step) {
      // From "collapsed" the first step up must open it, however small the step.
      if (saved.collapsed && step > 0) saved.collapsed = false;
      else if (!saved.collapsed) resize(el.offsetHeight + step);
    } else if (e.key === 'Home') saved.collapsed = true;
    else if (e.key === 'End') resize(maxHeight(window.innerHeight));
    else if (e.key === 'Enter') saved.collapsed = !saved.collapsed;
    else return;
    e.preventDefault();
    save({});
    layout();
  });
  window.addEventListener('resize', layout);
  // A longer draft makes the composer higher; it must never be cut off.
  // In the next frame: changing sizes inside the observer makes the browser report a loop.
  new ResizeObserver(() => requestAnimationFrame(layout)).observe(foot);

  // ---------- "Working…" ----------

  let since = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const seconds = h('span', { class: 'c-seconds' });
  const tick = () => (seconds.textContent = elapsed(Date.now() - since));
  function drawWorking(): void {
    working.hidden = !status.busy;
    if (!status.busy) return;
    const waiting = list.waiting();
    working.classList.toggle('waiting', waiting);
    fill(working, h('i', { class: `c-dot ${waiting ? 'ask' : 'running'}` }), waiting ? 'Waiting for your answer' : 'Working…', !waiting && seconds);
  }
  function setStatus(next: ChatStatus): void {
    if (next.busy && !timer) {
      since = Date.now();
      tick();
      timer = setInterval(tick, 1000); // exists only while Claude works
    } else if (!next.busy && timer) {
      clearInterval(timer);
      timer = undefined;
    }
    status = next;
    composer.status(next);
    drawWorking();
  }

  setStatus(status);
  layout();
  return {
    el,
    onMessage(msg) {
      switch (msg.type) {
        case 'chat':
          setStatus(msg.status);
          list.reset(msg.items);
          break;
        case 'chatItem':
          list.upsert(msg.item);
          break;
        case 'chatStatus':
          setStatus(msg.status);
          break;
        case 'agentStep':
          break; // for the cursor on the map
        default:
          composer.onMessage(msg);
      }
    },
  };
}
