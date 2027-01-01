// Beside the replay slider: to the previous and next prompt, and back to the latest one.
import type { PromptMove, PromptPlace } from '../../src/model/promptSteps';
import { icon } from './chatIcons';
import { fill, h } from './dom';

export function createPromptSteps(go: (move: PromptMove) => void): { el: HTMLElement; update(place: PromptPlace | undefined): void } {
  const step = (move: 'prev' | 'next', name: string) =>
    // At the end it is only marked as disabled: a button that is really disabled loses the keyboard focus.
    h('button', { class: `step ${move}`, 'aria-label': name, title: name, onclick: (e: Event) => {
      if ((e.currentTarget as Element).getAttribute('aria-disabled') !== 'true') go(move);
    } }, icon('chevron'));
  const prev = step('prev', 'Previous prompt');
  const next = step('next', 'Next prompt');
  const label = h('span', { class: 'label' });
  const time = h('time');
  const latest = h('button', { class: 'latest', 'aria-label': 'Go to the latest prompt', title: 'Go to the latest prompt and follow Claude', onclick: () => go('latest') }, 'Latest');
  const el = h('span', { class: 'prompts', role: 'group', 'aria-label': 'Prompts', hidden: true }, prev, label, time, next, latest);
  let before = '';

  function update(place: PromptPlace | undefined): void {
    const when = place ? promptTime(place.at) : '';
    // With the time in words: after midnight the same prompt is no longer one of today.
    const now = JSON.stringify([place, when]);
    if (now === before) return;
    before = now;
    el.hidden = !place;
    if (!place) return;
    fill(label, place.label);
    fill(time, when);
    label.title = time.title = `${place.label}\n${new Date(place.at).toLocaleString()}, prompt ${place.index} of ${place.total}`;
    prev.setAttribute('aria-disabled', String(place.index <= 1));
    next.setAttribute('aria-disabled', String(place.index >= place.total));
    // "Latest" goes away when it is pressed. The focus must not go with it.
    if (!place.behind && document.activeElement === latest) prev.focus();
    latest.hidden = !place.behind;
  }

  return { el, update };
}

/** "14:20" today, "3 Mar" before that, with the year if it is another one. The exact time is in the title. */
export function promptTime(at: number, now = Date.now(), locale?: string): string {
  const [d, today] = [new Date(at), new Date(now)];
  if (d.toDateString() === today.toDateString()) return [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
  const sameYear = d.getFullYear() === today.getFullYear();
  return d.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' });
}
