// The chat at the right of the map. It only shows and sends; the conversation itself lives in the extension.
// Here: the frame (width, folding away, "Working…") and the messages. See chatList.ts and chatComposer.ts.
import type { ChangedFile, ChatAgent, ChatFromWebview, ChatStatus, ChatToWebview } from '../../src/shared/chat';
import { createAgents, workingWith } from './chatAgents';
import { createChanges } from './chatChanges';
import { createComposer } from './chatComposer';
import { createDrop } from './chatDrop';
import { icon } from './chatIcons';
import { createList } from './chatList';
import { chatWidth, elapsed, folds } from './chatModel';
import { fill, h } from './dom';

export interface ChatSaved {
  /** Text typed but not sent. */
  draft?: string;
  /** Its width, as a part of the window. */
  part?: number;
  collapsed?: boolean;
}

export interface ChatHost {
  post(msg: ChatFromWebview): void;
  /** Open a file of the map in the editor, after a click on its name. */
  open(file: string): void;
  /** Show the change of a file that waits for keep or discard. */
  review(id: string): void;
  /** Screens a file may affect, and the way to see which. */
  reach(file: string): number;
  showReach(file: string): void;
  saved: ChatSaved;
  save(state: ChatSaved): void;
}

export interface Chat {
  el: HTMLElement;
  /** Brings the chat back; shown only while it is folded away. */
  opener: HTMLElement;
  /** The "drop it here" sign. Covers the map too, so it must not be inside the chat. */
  drop: HTMLElement;
  onMessage(msg: ChatToWebview): void;
  /** The change on show in the place of the map; null: the map itself. */
  showing(id: string | null): void;
  /** The map was read again: what a file reaches may be different. */
  newGraph(): void;
}

const KEY_STEP = 24;

export function createChat(host: ChatHost): Chat {
  const saved: ChatSaved = { ...host.saved };
  const save = (change: ChatSaved) => host.save({ ...Object.assign(saved, change) });
  let status: ChatStatus = { busy: false, mode: 'auto', model: '', effort: '', ponytail: false };

  // ---------- parts ----------

  const spoken = h('div', { class: 'c-sr', role: 'status', 'aria-live': 'polite' });
  const announce = (text: string) => void (spoken.textContent = text);
  /** Files Claude changed that wait for keep or discard. */
  let pending: ChangedFile[] = [];
  const changes = createChanges({ post: host.post, review: host.review, reach: host.reach, showReach: host.showReach, announce, focusLost: () => composer.focus() });
  /** The agents Claude started. */
  let team: ChatAgent[] = [];
  const agents = createAgents(announce);
  const list = createList({
    post: host.post,
    open: host.open,
    pending: (file) => pending.find((f) => f.file === file)?.id,
    review: host.review,
    announce,
    focusLost: () => composer.focus(),
    changed: (question) => {
      // Claude stands still until this is answered, so it must not stay hidden.
      if (question) show(true);
      layout();
      drawWorking();
    },
  });
  const fresh = h('button', { type: 'button', class: 'c-tool', title: 'New chat', 'aria-label': 'New chat', onclick: () => {
    host.post({ type: 'chatNew' });
    composer.focus();
  } }, icon('add'));
  const fold = h('button', { type: 'button', class: 'c-tool', title: 'Hide the chat', 'aria-label': 'Hide the chat', onclick: () => {
    show(false);
    opener.focus();
  } }, icon('fold'));
  const opener = h('button', { type: 'button', class: 'c-opener', title: 'Show the chat', onclick: () => {
    show(true);
    composer.focus();
  } }, icon('chat'), 'Chat');
  const composer = createComposer({
    post(msg) {
      host.post(msg);
      if (msg.type === 'chatSend') list.toBottom();
    },
    sent: () => list.prompts(),
    draft: (draft) => save({ draft }),
  }, saved.draft ?? '');
  const title = h('span', { class: 'c-title' });
  const head = h('div', { class: 'c-head' }, title, composer.history, fresh, fold);
  const intro = h('div', { class: 'c-intro' },
    h('p', {}, 'Say what you want changed. Your Claude Code does the work, and the map shows where.'),
    h('p', {}, h('b', {}, '@'), ' mentions a file, ', h('b', {}, '/'), ' lists the commands.'));
  const drop = createDrop({ files: (files) => {
    show(true);
    composer.drop(files);
  }, uris: (uris) => host.post({ type: 'chatDropped', uris }) });
  const working = h('div', { class: 'c-working' });
  const handle = h('div', { class: 'c-handle', role: 'separator', tabindex: 0, 'aria-orientation': 'vertical', 'aria-label': 'Resize the chat', title: 'Drag to resize, double-click for the normal width' });
  const foot = h('div', { class: 'c-foot' }, h('div', { class: 'c-col' }, working, agents.el, changes.el, composer.el));
  const el = h('section', { id: 'chat', 'aria-label': 'Chat with Claude Code' }, handle, head, list.el, intro, foot, spoken);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing && status.busy) host.post({ type: 'chatStop' });
  });

  // ---------- width ----------

  function layout(): void {
    const empty = list.empty();
    const width = chatWidth(saved.part, window.innerWidth);
    title.textContent = list.prompts()[0]?.replace(/\s+/g, ' ') ?? 'Chat with your Claude Code';
    list.el.hidden = fresh.hidden = empty;
    intro.hidden = !empty;
    el.hidden = !!saved.collapsed;
    opener.hidden = !saved.collapsed;
    el.style.width = `${width}px`;
    handle.setAttribute('aria-valuemin', String(chatWidth(0, window.innerWidth)));
    handle.setAttribute('aria-valuemax', String(chatWidth(1, window.innerWidth)));
    handle.setAttribute('aria-valuenow', String(width));
  }
  function show(open: boolean): void {
    if (open === !saved.collapsed) return;
    save({ collapsed: !open });
    layout();
  }
  function resize(width: number): void {
    saved.collapsed = folds(width);
    if (!saved.collapsed) saved.part = chatWidth(width / window.innerWidth, window.innerWidth) / window.innerWidth;
    layout();
  }
  handle.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    const from = { x: e.clientX, width: el.offsetWidth, part: saved.part };
    handle.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      if (m.clientX !== from.x || handle.classList.contains('on')) {
        handle.classList.add('on');
        resize(from.width + from.x - m.clientX);
      }
    };
    handle.addEventListener('pointermove', move);
    // Also fires when the pointer is cancelled, or when the panel folds away under it.
    handle.addEventListener('lostpointercapture', () => {
      handle.removeEventListener('pointermove', move);
      handle.classList.remove('on');
      if (saved.collapsed) saved.part = from.part; // not the last narrow width on the way out
      save({});
    }, { once: true });
  });
  handle.addEventListener('dblclick', () => {
    saved.part = undefined;
    save({});
    layout();
  });
  handle.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: KEY_STEP, ArrowRight: -KEY_STEP }[e.key];
    if (step) resize(el.offsetWidth + step);
    else if (e.key === 'Home') resize(chatWidth(0, window.innerWidth));
    else if (e.key === 'End') resize(window.innerWidth);
    else return;
    e.preventDefault();
    save({});
  });
  window.addEventListener('resize', layout);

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
    fill(working, h('i', { class: `c-dot ${waiting ? 'ask' : 'running'}` }), h('span', { class: 'c-what' }, waiting ? 'Waiting for your answer' : workingWith(team)), !waiting && seconds);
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
    changes.busy(next.busy);
    agents.busy(next.busy);
    drawWorking();
  }

  setStatus(status);
  layout();
  return {
    el,
    opener,
    drop,
    showing: changes.shown,
    newGraph: changes.redraw,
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
        case 'chatChangeText':
          break; // for the cursor on the map and the review
        case 'chatAgents': {
          const before = workingWith(team);
          team = msg.agents;
          agents.agents(team);
          if (workingWith(team) !== before) drawWorking();
          break;
        }
        case 'chatChanges':
          pending = msg.files;
          changes.files(pending);
          break;
        case 'chatInsert':
        case 'chatImage':
          show(true); // something was added to the message
          composer.onMessage(msg);
          break;
        default:
          composer.onMessage(msg);
      }
    },
  };
}
