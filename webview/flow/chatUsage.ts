// How much of the user's Claude plan is left, as a bar in the text box. The 5-hour limit is always there when it is
// known; the weekly one joins it only when it is nearly used up, because then it is the one that will stop the user.
import type { ChatUsage, UsageLimit } from '../../src/shared/chat';
import { fill, h } from './dom';

const WEEK_FROM = 25;
/** Percent left. */
const LOW = 25;
const VERY_LOW = 10;

export interface UsageBar {
  name: string;
  left: number;
  level: '' | 'low' | 'out';
  resets: string;
  title: string;
}

/** Pure. A limit that has started again since we heard of it is unknown, so it is not shown. */
export function usageBars(usage: ChatUsage, now: number): UsageBar[] {
  const bar = (name: string, long: string, l: UsageLimit | undefined): UsageBar[] => {
    if (!l || l.resetsAt <= now) return [];
    const left = 100 - l.used;
    const resets = resetTime(l.resetsAt, now);
    return [{ name, left, level: left <= VERY_LOW ? 'out' : left <= LOW ? 'low' : '', resets, title: `${long} limit of your Claude plan: ${left}% left, ${l.used}% used. Starts again ${resets}.` }];
  };
  const week = bar('Week', 'Weekly', usage.week);
  const five = bar('5h', '5-hour', usage.fiveHour);
  if (five.length && week.length) five[0].title += `\n${week[0].title}`;
  return [...five, ...week.filter((w) => !five.length || w.left <= WEEK_FROM)];
}

function resetTime(at: number, now: number): string {
  const time = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return new Date(at).toDateString() === new Date(now).toDateString() ? `at ${time}` : `${new Date(at).toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

export function createUsage(): { el: HTMLElement; set(usage: ChatUsage): void } {
  const el = h('div', { class: 'c-usage' });
  el.hidden = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function set(usage: ChatUsage): void {
    const now = Date.now();
    const bars = usageBars(usage, now);
    el.hidden = !bars.length;
    fill(el, ...bars.map((b) => {
      const track = h('i', { class: 'c-track' }, h('i'));
      track.style.setProperty('--left', `${b.left}%`);
      return h('span', { class: `c-limit ${b.level}`, role: 'img', title: b.title, 'aria-label': b.title }, h('b', {}, b.name), track, h('span', {}, `${b.left}% left`), h('span', { class: 'c-resets' }, `resets ${b.resets}`));
    }));
    clearTimeout(timer);
    // One timer for the moment the next one starts again, instead of looking at the clock.
    const next = [usage.fiveHour, usage.week].flatMap((l) => (l && l.resetsAt > now ? [l.resetsAt] : []));
    if (next.length) timer = setTimeout(() => set(usage), Math.min(...next) - now + 1000);
  }
  return { el, set };
}
