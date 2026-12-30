// How the map turns into a close-up and back: a card that was on the screen grows from where it was, a new
// one pops in. Without that, every edit would look like a jump to another page. Web Animations of transform
// and opacity on a handful of cards: they end by themselves.
import { popIn } from './agentCursor';
import type { Camera } from './agentFollow';
import type { CloseUp } from './closeup';
import type { Card, Rect } from './layout';

const MS = 420;
const still = matchMedia('(prefers-reduced-motion: reduce)');

export const onScreen = (r: Rect, cam: Camera): Rect => ({ x: r.x * cam.z + cam.x, y: r.y * cam.z + cam.y, w: r.w * cam.z, h: r.h * cam.z });

/** Nothing to draw anew? An edit gets a new object whenever something about it changed. */
export function sameCloseUp(a: CloseUp | null, b: CloseUp | null): boolean {
  if (!a || !b) return a === b;
  const list = (x: string[], y: string[]) => x.length === y.length && x.every((id, i) => id === y[i]);
  return list(a.ids, b.ids) && list(a.changed, b.changed) && a.more === b.more && a.changed.every((id) => a.edits.get(id) === b.edits.get(id));
}

/** `from`: where the card was on the screen before, if it was. */
export function arrive(cards: Card[], els: Map<string, HTMLElement>, from: (id: string) => Rect | undefined, cam: Camera, lines: Element[]): void {
  let moved = false;
  for (const c of cards) {
    const el = els.get(c.id);
    if (!el) continue;
    const old = from(c.id);
    const now = onScreen(c, cam);
    if (!old) {
      moved = true;
      popIn(el, still.matches ? 0 : 160);
      continue;
    }
    const [dx, dy, scale] = [(old.x - now.x) / cam.z, (old.y - now.y) / cam.z, old.w / now.w];
    if (Math.hypot(dx, dy) < 1 && Math.abs(scale - 1) < 0.01) continue;
    moved = true;
    if (still.matches) continue;
    el.animate([{ transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${scale})` }, { transformOrigin: '0 0', transform: 'none' }], { duration: MS, easing: 'ease-in-out' });
  }
  // The lines are drawn for the new places: they wait until the cards are there.
  if (moved) for (const el of lines) fadeIn(el, still.matches ? 0 : MS * 0.7);
}

export function fadeIn(el: Element, delay = 0): void {
  el.animate([{ opacity: 0 }, {}], { duration: 260, delay, fill: 'backwards', easing: 'ease-out' });
}
