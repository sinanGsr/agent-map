// Small pictures of screens, drawn from what their code shows: a login screen has two fields and a
// button because the code does. Not a rendering of the real app, and it does not pretend to be one.
import type { FlowNode, WireItem } from '../../src/shared/flow';
import { h } from './dom';

/** Rough height of each piece in px, to stop before the screen is full. */
const HEIGHT: Record<WireItem['kind'], number> = { title: 18, text: 12, input: 24, button: 22, image: 38, list: 54, map: 62, tabs: 18, toggle: 16, chart: 44 };
const ROOM = { phone: 186, browser: 116 };
/** More than this and the screen is all one sees. */
const MOST = 340;

/** Height that shows every piece, for a screen that is being worked on: the new field must not be the one cut off. */
export function fullRoom(n: FlowNode): number {
  const all = (n.wire ?? []).reduce((sum, w) => sum + HEIGHT[w.kind], 0);
  return Math.max(ROOM[n.device ?? 'browser'], Math.min(MOST, all + 4));
}

/** How much higher than usual its card has to be for that. */
export const extraRoom = (n: FlowNode) => fullRoom(n) - ROOM[n.device ?? 'browser'];

export function preview(n: FlowNode, full = false): HTMLElement {
  const device = n.device ?? 'browser';
  const items: HTMLElement[] = [];
  let left = full ? fullRoom(n) : ROOM[device];
  for (const [i, item] of (n.wire ?? []).entries()) {
    if (HEIGHT[item.kind] > left) continue;
    left -= HEIGHT[item.kind];
    const el = piece(item);
    // Some pieces are left out, so the agent's cursor cannot find one by counting.
    el.dataset.index = String(i);
    items.push(el);
  }
  return h('span', { class: `device ${device}`, 'aria-hidden': 'true' },
    device === 'phone' ? h('span', { class: 'notch' }) : h('span', { class: 'chrome' }, h('i'), h('i'), h('i'), h('u', {}, n.sub.startsWith('/') ? n.sub : '')),
    h('span', { class: `ui${items.length ? '' : ' unknown'}` }, ...(items.length ? items : [h('i'), h('i'), h('i')])));
}

/** The same, but tiny and without words: for a box that stands for many screens. */
export function thumbnail(n: FlowNode): HTMLElement {
  const kinds = (n.wire ?? []).slice(0, 5).map((w) => w.kind);
  return h('span', { class: `thumb ${n.device ?? 'browser'}`, 'aria-hidden': 'true' }, ...(kinds.length ? kinds : ['text', 'text']).map((k) => h('i', { class: k })));
}

function piece(item: WireItem): HTMLElement {
  const label = item.label ?? '';
  switch (item.kind) {
    case 'title':
      return h('span', { class: 'w title' }, label || h('i'));
    case 'text':
      return h('span', { class: 'w text' }, label || h('i'));
    case 'input':
      return h('span', { class: 'w input' }, label);
    case 'button':
      return h('span', { class: `w button${label ? '' : ' bare'}` }, label);
    case 'toggle':
      return h('span', { class: 'w toggle' }, h('i'), label);
    case 'tabs':
      return h('span', { class: 'w tabs' }, h('i'), h('i'), h('i'));
    case 'list':
      return h('span', { class: 'w list' }, ...[0, 1, 2].map(() => h('span', {}, h('i'), h('u'))));
    case 'chart':
      return h('span', { class: 'w chart' }, ...[45, 70, 55, 90, 65].map((p) => h('i', { style: `height:${p}%` })));
    default:
      return h('span', { class: `w ${item.kind}` });
  }
}
