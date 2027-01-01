// The pointer with the name tag "AI agent", its popups and the ring on the piece being changed.
// Only the DOM and its motion: where to go and what to say is decided in agent.ts.
//
// It lives above the map, not in it: so it keeps its size at any zoom, and moving it repaints nothing.
// Frames are only needed while it glides. What repeats (typing, scanning, bobbing) are Web Animations of
// transform and opacity: the browser runs those without us, and they end by themselves.
import { ease, type Camera } from './agentFollow';
import { h } from './dom';
import type { Rect } from './layout';

export interface Pt {
  x: number;
  y: number;
}
export type Mood = 'edit' | 'read' | 'idle' | 'wait' | 'rest';

/** Repeating motion stops after this: a command that runs for an hour must not cost an hour of frames. */
const CALM_AFTER = 20_000;
const MAX_CHIPS = 3;
const CHIP_STEP = 27;
const still = matchMedia('(prefers-reduced-motion: reduce)');

const NS = 'http://www.w3.org/2000/svg';
function arrow(): SVGElement {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 20 22');
  s.setAttribute('class', 'arrow');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', 'M2 2 L17.5 9.5 L10.6 11.6 L7.6 18.6 Z');
  s.append(p);
  return s;
}

interface Chip {
  el: HTMLElement;
  words: string;
  typing?: number;
}

export class AgentCursor {
  private name = h('span', { class: 'name' });
  private body = h('div', { class: 'body' }, arrow(), this.name);
  private popups = h('div', { class: 'chips' });
  private pointer = h('div', { class: 'pointer' }, this.body, this.popups);
  private ringEl = h('div', { class: 'ring', hidden: true });
  /** Moves exactly like the map, so what is inside uses map coordinates. */
  private onMap = h('div', { class: 'onmap' }, this.ringEl);
  el = h('div', { class: 'agent-cursor', 'aria-hidden': 'true', hidden: true }, this.onMap, this.pointer);

  /** `color`: of an agent Claude started (ChatAgent.color). Claude's own cursor has none. */
  constructor(private readonly label = 'AI agent', color?: number) {
    this.name.textContent = label;
    if (color !== undefined) this.el.dataset.agent = String(color);
  }

  /** Position of the tip on the map. */
  at: Pt = { x: 0, y: 0 };
  private glide?: { from: Pt; bend: Pt; to: Pt; start?: number; ms: number; then: () => void };
  private motion?: Animation;
  private pulse?: Animation;
  private mood: Mood = 'rest';
  private reach: Rect | null = null;
  private motionZoom = 1;
  private chips: Chip[] = [];
  private ringRect: Rect | null = null;
  private side = '';
  private fade?: number;
  private stacked = 0;

  get visible(): boolean {
    return !this.el.hidden;
  }
  /** Fading out. */
  get leaving(): boolean {
    return this.fade !== undefined;
  }
  get gliding(): boolean {
    return !!this.glide;
  }

  show(): void {
    clearTimeout(this.fade);
    this.fade = undefined;
    this.el.classList.remove('gone');
    this.el.hidden = false;
  }

  /** Fade out, and then cost nothing at all. */
  leave(): void {
    if (this.el.hidden || this.fade !== undefined) return;
    this.el.classList.add('gone');
    this.fade = window.setTimeout(() => this.hide(), 400);
  }

  hide(): void {
    clearTimeout(this.fade);
    this.fade = undefined;
    this.glide = undefined;
    this.setMood('rest', null, 1);
    this.ring(null);
    this.clearChips();
    this.el.hidden = true;
  }

  /** So many others are on the same spot: a step aside, with name and popups where theirs are not. */
  stack(n: number): void {
    if (n === this.stacked) return;
    this.stacked = n;
    this.el.style.setProperty('--n', String(n));
  }

  // ---------- moving ----------

  /** How long the way takes at this zoom. */
  static duration(px: number, hurry: boolean): number {
    if (still.matches || px < 2) return 0;
    return Math.min(hurry ? 420 : 900, 350 + px * 0.6);
  }

  goTo(to: Pt, ms: number, then: () => void): void {
    this.motion?.cancel();
    this.motion = undefined;
    if (!ms) {
      this.glide = undefined;
      this.at = to;
      return then();
    }
    const from = this.at;
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    // A hand never moves in a straight line. Always bending the same way relative to the direction looks calm.
    this.glide = { from, to, ms, then, bend: { x: from.x + dx / 2 + dy * 0.16, y: from.y + dy / 2 - dx * 0.16 } };
  }

  /** One frame of the way. */
  step(now: number): void {
    const g = this.glide;
    if (!g) return;
    g.start ??= now;
    const t = Math.min(1, (now - g.start) / g.ms);
    const k = ease(t);
    const at = (a: number, b: number, c: number) => (1 - k) * (1 - k) * a + 2 * (1 - k) * k * b + k * k * c;
    this.at = { x: at(g.from.x, g.bend.x, g.to.x), y: at(g.from.y, g.bend.y, g.to.y) };
    if (t < 1) return;
    this.glide = undefined;
    g.then();
  }

  /** Put everything where the camera shows it. The pointer stays inside the view, wherever the map is. */
  sync(cam: Camera, view: { w: number; h: number }): void {
    if (this.el.hidden) return;
    if (this.ringRect) this.onMap.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`;
    const x = Math.max(8, Math.min(view.w - 22, this.at.x * cam.z + cam.x - this.stacked * 16));
    const y = Math.max(8, Math.min(view.h - 48, this.at.y * cam.z + cam.y));
    this.pointer.style.transform = `translate(${x}px, ${y}px)`;
    // Near an edge the texts go to the other side.
    const side = `${x > view.w - 260 ? 'left' : ''}${y < 100 ? ' low' : ''}`;
    if (side !== this.side) {
      this.side = side;
      this.pointer.className = `pointer ${side}`;
    }
    // The size of the movement depends on the zoom.
    if (this.motion && this.reach && Math.abs(cam.z / this.motionZoom - 1) > 0.25) this.setMood(this.mood, this.reach, cam.z);
  }

  /** What the pointer does at its place. `reach`: the part of the map it does it on. */
  setMood(mood: Mood, reach: Rect | null, zoom: number): void {
    this.motion?.cancel();
    this.motion = undefined;
    this.mood = mood;
    this.reach = reach;
    this.motionZoom = zoom;
    this.el.classList.toggle('waiting', mood === 'wait');
    const label = mood === 'wait' ? 'Needs your OK' : this.label;
    if (this.name.textContent !== label) this.name.textContent = label;
    if (mood === 'rest' || still.matches) return;
    const w = Math.min(44, (reach?.w ?? 0) * zoom * 0.3);
    const scan = Math.max(16, Math.min(260, (reach?.h ?? 0) * zoom * 0.6));
    const to = (x: number, y: number) => ({ transform: `translate(${x}px, ${y}px)`, easing: 'ease-in-out' });
    const [frames, ms] =
      mood === 'edit' ? [[to(0, 0), to(-w, -2), to(-w * 0.45, 3), to(-w * 0.8, 0), to(w * 0.1, -3), to(0, 0)], 2100]
      : mood === 'read' ? [[to(0, 0), to(6, scan * 0.5), to(-2, scan), to(0, 0)], 3600]
      : mood === 'wait' ? [[to(0, 0), to(0, 6), to(0, 0)], 1300]
      : [[to(0, 0), to(1, -4), to(0, 0)], 2600] as const;
    this.motion = this.body.animate([...frames], { duration: ms as number, iterations: Math.ceil(CALM_AFTER / (ms as number)) });
  }

  // ---------- ring, ripple ----------

  ring(r: Rect | null): void {
    this.pulse?.cancel();
    this.pulse = undefined;
    this.ringRect = r;
    this.ringEl.hidden = !r;
    if (!r) return;
    const pad = 3;
    Object.assign(this.ringEl.style, { left: `${r.x - pad}px`, top: `${r.y - pad}px`, width: `${r.w + 2 * pad}px`, height: `${r.h + 2 * pad}px` });
    if (!still.matches) this.pulse = this.ringEl.animate([{ opacity: 1 }, { opacity: 0.4 }, { opacity: 1 }], { duration: 1200, iterations: Math.ceil(CALM_AFTER / 1200) });
  }

  /** A click: the change is made. */
  ripple(): void {
    if (still.matches) return;
    const el = h('div', { class: 'ripple' });
    this.pointer.prepend(el);
    el.animate([{ transform: 'scale(.2)', opacity: 0.9 }, { transform: 'scale(1)', opacity: 0 }], { duration: 520, easing: 'ease-out' }).onfinish = () => el.remove();
    this.body.animate([{ scale: 1 }, { scale: 0.86 }, { scale: 1 }], { duration: 240 });
  }

  // ---------- popups ----------

  /** A new popup pushes the older ones up, where they fade. The newest stays as long as it is true. */
  say(text: string, opts: { typed?: string; tone?: 'good' | 'bad' | 'ask' } = {}): void {
    const el = h('span', { class: `chip ${opts.tone ?? ''}` }, text);
    const chip: Chip = { el, words: text + (opts.typed ?? '') };
    if (opts.typed) this.type(chip, opts.typed);
    this.popups.append(el);
    this.chips.push(chip);
    while (this.chips.length > MAX_CHIPS) this.drop(this.chips[0]);
    this.chips.forEach((c, i) => {
      const up = this.chips.length - 1 - i;
      c.el.style.setProperty('--up', `${-up * CHIP_STEP}px`);
      c.el.style.opacity = String(1 - up * 0.3);
    });
    const older = this.chips.at(-2);
    if (older) window.setTimeout(() => this.drop(older), 1500);
    if (!still.matches) el.animate([{ opacity: 0, translate: '0 12px' }, { opacity: 1, translate: '0 0' }], { duration: 220, easing: 'ease-out' });
  }

  /** The same step with more detail: correct the popup instead of adding one. */
  correct(text: string, typed?: string): void {
    const chip = this.chips.at(-1);
    if (!chip) return this.say(text, { typed });
    if (chip.words === text + (typed ?? '')) return;
    chip.words = text + (typed ?? '');
    clearInterval(chip.typing);
    chip.el.replaceChildren(text);
    if (typed) this.type(chip, typed);
  }

  private type(chip: Chip, text: string): void {
    const out = h('b');
    chip.el.append(' → ', out);
    if (still.matches) return void out.append(text);
    const letters = [...text];
    let n = 0;
    chip.typing = window.setInterval(() => {
      out.textContent = letters.slice(0, ++n).join('');
      if (n >= letters.length) clearInterval(chip.typing);
    }, 38);
  }

  private drop(chip: Chip): void {
    const i = this.chips.indexOf(chip);
    if (i < 0) return;
    this.chips.splice(i, 1);
    clearInterval(chip.typing);
    chip.el.style.opacity = '0';
    window.setTimeout(() => chip.el.remove(), 260);
  }

  private clearChips(): void {
    for (const c of this.chips) clearInterval(c.typing);
    this.chips = [];
    this.popups.replaceChildren();
  }
}

/** A piece of a screen that was just added or changed. */
export function popIn(el: Element, delay: number): void {
  const from = still.matches ? { opacity: 0 } : { opacity: 0, transform: 'scale(.6)' };
  const over = still.matches ? { opacity: 1 } : { opacity: 1, transform: 'scale(1.07)', offset: 0.7 };
  el.animate([from, over, still.matches ? { opacity: 1 } : { opacity: 1, transform: 'scale(1)' }], { duration: 420, delay, easing: 'ease-out', fill: 'backwards' });
}
