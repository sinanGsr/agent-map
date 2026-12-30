// The conversation: one element per item. An update touches only the item it is about.
import type { ChatFromWebview, ChatItem } from '../../src/shared/chat';
import { icon } from './chatIcons';
import { answeredLine, permissionCard, titleOf } from './chatPermission';
import { h } from './dom';
import { createMarkdown, type Markdown } from './markdown';

export interface ChatList {
  el: HTMLElement;
  /** Show exactly these items. */
  reset(items: ChatItem[]): void;
  upsert(item: ChatItem): void;
  toBottom(): void;
  empty(): boolean;
  /** Claude cannot go on before the user answers. */
  waiting(): boolean;
  /** What the user sent, oldest first. */
  prompts(): string[];
}

export interface ListHost {
  post(msg: ChatFromWebview): void;
  open(file: string): void;
  /** The id of the change of this file, while it waits for keep or discard. */
  pending(file: string): string | undefined;
  review(id: string): void;
  /** For screen readers. */
  announce(text: string): void;
  /** Items were added, removed or answered. */
  changed(newQuestion: boolean): void;
  /** The element with the keyboard focus is about to disappear. */
  focusLost(): void;
}

interface Row {
  item: ChatItem;
  key: string;
  el: HTMLElement;
  md?: Markdown;
}

/** After drawing streamed text, leave the thread alone for so many times as long. */
const REST = 3;
const REST_MAX = 1000;

/** This close to the end still counts as "at the bottom". */
const NEAR = 24;

export function createList(host: ListHost): ChatList {
  const rows = new Map<string, Row>();
  /** What the user picked. The host only reports back that it was answered. */
  const picked = new Map<string, Record<string, string>>();
  const list = h('div', { class: 'c-col' });
  // role=log would read every streamed word aloud: finished messages are announced instead.
  const log = h('div', { class: 'c-log', role: 'log', 'aria-live': 'off', 'aria-label': 'Conversation', tabindex: 0 }, list);
  const jump = h('button', { type: 'button', class: 'c-jump', title: 'Jump to latest', 'aria-label': 'Jump to latest', onclick: () => toBottom() }, icon('chevron'));
  jump.hidden = true;
  const el = h('div', { class: 'c-logbox' }, log, jump);

  /** The user is at the end, so follow new text. Scrolling up turns this off. */
  let follow = true;
  const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < NEAR;
  log.addEventListener('scroll', () => {
    follow = atEnd();
    jump.hidden = follow;
  }, { passive: true });
  const stay = () => {
    if (follow) log.scrollTop = log.scrollHeight;
    else jump.hidden = atEnd();
  };
  // The list as well: rows out of sight only have an estimated height until they are first shown (chat.css).
  const sizes = new ResizeObserver(stay);
  sizes.observe(log);
  sizes.observe(list);
  function toBottom(): void {
    follow = true;
    jump.hidden = true;
    log.scrollTop = log.scrollHeight;
  }

  // Streamed text arrives in many small pieces: draw at most once per frame, the newest state.
  const pending = new Map<string, ChatItem>();
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Until then streamed text waits. */
  let restUntil = 0;
  const nextFrame = () => (frame ||= requestAnimationFrame(flush));
  function cancel(): void {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = 0;
    timer = undefined;
  }
  function flush(): void {
    cancel();
    const items = [...pending.values()];
    pending.clear();
    const start = performance.now();
    draw(items);
    // The map shares this thread. When a slow computer needs long for one update, text comes in larger
    // pieces instead of taking all the time. After a timeout, so that the browser's own work counts too.
    if (items.some(isStreaming)) setTimeout(() => {
      const now = performance.now();
      restUntil = now + Math.min(REST_MAX, REST * (now - start));
    });
  }

  function draw(items: ChatItem[]): void {
    let structure = false;
    let question: Row | undefined;
    for (const item of items) {
      const old = rows.get(item.id);
      const key = JSON.stringify(item);
      if (old?.key === key) continue; // also keeps a half-filled answer
      if (old?.md && item.kind === 'assistant') {
        old.md.update(item.text, !!item.streaming);
        old.item = item;
        old.key = key;
      } else {
        structure = true;
        const row = build(item, key);
        if (old) {
          const focused = old.el.contains(document.activeElement);
          old.el.replaceWith(row.el);
          if (focused) host.focusLost();
        } else list.append(row.el);
        rows.set(item.id, row);
        if (isWaiting(item) && !question) question = row;
      }
      announce(item);
    }
    // With several questions open, the one the user may be answering stays in view.
    const others = question && [...rows.values()].some((r) => r !== question && isWaiting(r.item) && !items.includes(r.item));
    if (structure) host.changed(!!question);
    if (question && !others) show(question.el);
    else stay();
  }

  /** Bring a question into view: its start, when it is higher than the list. */
  function show(card: HTMLElement): void {
    const top = card.offsetTop - 8;
    const bottom = card.offsetTop + card.offsetHeight + 8;
    const seen = top >= log.scrollTop && bottom <= log.scrollTop + log.clientHeight;
    if (!seen) log.scrollTop = Math.min(top, bottom - log.clientHeight);
    follow = atEnd();
    jump.hidden = follow;
  }

  function announce(item: ChatItem): void {
    if (item.kind === 'assistant' && !item.streaming) host.announce(item.text.slice(0, 400));
    else if (item.kind === 'permission' && item.status === 'waiting') host.announce(`${titleOf(item)} ${item.questions?.[0]?.question ?? item.detail}`);
    else if (item.kind === 'notice') host.announce(item.text);
    else if (item.kind === 'tool' && item.status === 'failed') host.announce(`${item.tool} failed. ${item.error ?? ''}`);
  }

  function build(item: ChatItem, key: string): Row {
    switch (item.kind) {
      case 'user':
        return { item, key, el: h('div', { class: 'c-user' }, item.text, !!item.images && h('small', {}, `${item.images} ${item.images === 1 ? 'image' : 'images'} attached`)) };
      case 'assistant': {
        const md = createMarkdown();
        md.update(item.text, !!item.streaming);
        return { item, key, md, el: h('div', { class: 'c-item c-far', style: `--tall: ${tallness(item.text)}px` }, h('i', { class: 'c-dot' }), md.el) };
      }
      case 'tool':
        return { item, key, el: toolRow(item, host) };
      case 'permission': {
        if (item.status !== 'waiting') return { item, key, el: h('div', { class: 'c-item' }, answeredLine(item, picked.get(item.id))) };
        const card = permissionCard(item, (allow, answers) => {
          if (answers) picked.set(item.id, answers);
          host.post({ type: 'chatAnswer', id: item.id, allow, answers });
          host.focusLost(); // a disabled button cannot keep the focus
        });
        return { item, key, el: h('div', { class: 'c-item' }, card) };
      }
      case 'notice':
        return { item, key, el: h('div', { class: `c-notice ${item.level}` }, item.text) };
    }
  }

  return {
    el,
    reset(items) {
      cancel();
      pending.clear();
      const ids = new Set(items.map((i) => i.id));
      const fresh = !items.some((i) => rows.has(i.id));
      for (const [id, row] of rows) {
        if (ids.has(id)) continue;
        row.el.remove();
        rows.delete(id);
        picked.delete(id);
      }
      if (fresh) follow = true;
      draw(items);
      // Same items, other order: put them right, and only then, because moving an element drops its focus.
      items.forEach((item, i) => {
        const row = rows.get(item.id)!.el;
        if (list.children[i] !== row) list.insertBefore(row, list.children[i] ?? null);
      });
      host.changed(false);
    },
    upsert(item) {
      pending.set(item.id, item);
      const rest = isStreaming(item) ? restUntil - performance.now() : 0;
      if (rest <= 0) nextFrame();
      else timer ??= setTimeout(nextFrame, rest);
    },
    toBottom,
    empty: () => !rows.size,
    prompts: () => [...rows.values()].flatMap((r) => (r.item.kind === 'user' && r.item.text ? [r.item.text] : [])),
    waiting: () => [...rows.values()].some((r) => isWaiting(r.item)),
  };
}

const isStreaming = (item: ChatItem) => item.kind === 'assistant' && !!item.streaming;
const isWaiting = (item: ChatItem) => item.kind === 'permission' && item.status === 'waiting';

/** Roughly how high a text will be. Only so that the scroll bar does not jump much. */
const tallness = (text: string) => 20 * Math.ceil(text.length / 45);

const STATUS_NAMES = { running: 'running', done: 'done', failed: 'failed' };
/** Tools whose entry is about a change, so a click on it shows the change. */
const CHANGES = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
function toolRow(t: Extract<ChatItem, { kind: 'tool' }>, host: ListHost): HTMLElement {
  return h('div', { class: 'c-item c-far' },
    h('div', { class: 'c-row' },
      h('i', { class: `c-dot ${t.status}` }),
      h('b', {}, t.tool),
      h('span', { class: 'c-sr' }, STATUS_NAMES[t.status]),
      t.file
        ? fileButton(t, t.file, host)
        : h('span', { class: 'c-detail', title: t.detail }, t.detail),
      !!(t.added || t.removed) && h('span', { class: 'c-count' },
        h('span', { class: 'add', 'aria-label': `${t.added ?? 0} lines added` }, `+${t.added ?? 0}`), ' ',
        h('span', { class: 'del', 'aria-label': `${t.removed ?? 0} lines removed` }, `−${t.removed ?? 0}`))),
    t.status === 'failed' && t.error && h('div', { class: 'c-error' }, t.error));
}

/** Opens the change while the file waits for keep or discard, and the file itself before and after that. */
function fileButton(t: Extract<ChatItem, { kind: 'tool' }>, file: string, host: ListHost): HTMLElement {
  const change = () => (CHANGES.has(t.tool) ? host.pending(file) : undefined);
  // Asked at the last moment: this row is not drawn again when the file is kept.
  const name = () => (button.title = change() ? 'Show the change' : `Open ${t.detail}`);
  const button = h('button', { type: 'button', class: 'c-detail c-file', onpointerenter: name, onfocus: name, onclick: () => {
    const id = change();
    if (id) host.review(id);
    else host.open(file);
  } }, t.detail);
  name();
  return button;
}
