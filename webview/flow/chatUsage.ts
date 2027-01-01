// How much of the user's Claude plan is used, as a tiny bar in the text box that fills up. The 5-hour limit is always there when it is
// known; the weekly one joins it only when it is nearly used up, because then it is the one that will stop the user.
import type { ChatUsage, UsageLimit } from '../../src/shared/chat';
import { fill, h } from './dom';

/** Percent used. */
const WEEK_FROM = 75;
const HIGH = 75;
const NEARLY_ALL = 90;

export interface UsageBar {
  name: string;
  used: number;
  level: '' | 'high' | 'full';
  title: string;
}

/** Pure. A limit that has started again since we heard of it is unknown, so it is not shown. */
export function usageBars(usage: ChatUsage, now: number): UsageBar[] {
  const bar = (name: string, long: string, l: UsageLimit | undefined): UsageBar[] => {
    if (!l || l.resetsAt <= now) return [];
    return [{ name, used: l.used, level: l.used >= NEARLY_ALL ? 'full' : l.used >= HIGH ? 'high' : '', title: `${long} limit of your Claude plan: ${l.used}% used. Starts again ${resetTime(l.resetsAt, now)}.` }];
  };
  const week = bar('Week', 'Weekly', usage.week);
  const five = bar('5h', '5-hour', usage.fiveHour);
  if (five.length && week.length) five[0].title += `\n${week[0].title}`;
  return [...five, ...week.filter((w) => !five.length || w.used >= WEEK_FROM)];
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
      track.style.setProperty('--used', `${b.used}%`);
      return h('span', { class: `c-limit ${b.level}`, role: 'img', title: b.title, 'aria-label': b.title }, h('b', {}, b.name), track, h('span', {}, `${b.used}%`));
    }));
    clearTimeout(timer);
    // One timer for the moment the next one starts again, instead of looking at the clock.
    const next = [usage.fiveHour, usage.week].flatMap((l) => (l && l.resetsAt > now ? [l.resetsAt] : []));
    if (next.length) timer = setTimeout(() => set(usage), Math.min(...next) - now + 1000);
  }
  return { el, set };
}
