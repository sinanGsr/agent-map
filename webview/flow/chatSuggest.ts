// The list above the text box while typing "/command" or "@file". The text keeps the focus.
import type { ChatCommand } from '../../src/shared/chat';
import { triggerAt, type Trigger } from './chatModel';
import { fill, h } from './dom';

export interface Suggestion {
  name: string;
  hint?: string;
  /** Replaces what was typed. */
  text: string;
}

export interface Suggest {
  el: HTMLElement;
  /** After every change of the text or the caret. */
  update(): void;
  close(): void;
  /** New results for the open list. */
  show(kind: Trigger['kind'], query: string, found: Suggestion[], empty: string): void;
  /** True if the key was for the list. */
  key(e: KeyboardEvent): boolean;
}

/** @param search asks for results; they come back through `show`, now or later. */
export function createSuggest(text: HTMLTextAreaElement, search: (t: Trigger) => void, changed: () => void): Suggest {
  const el = h('div', { class: 'c-menu c-suggest', role: 'listbox', id: 'c-suggest', 'aria-label': 'Suggestions' });
  el.hidden = true;
  let trigger: Trigger | null = null;
  /** Closed with Esc: stays closed until another "/" or "@" is typed. */
  let dismissed = -1;
  let found: Suggestion[] = [];
  let at = 0;

  function close(): void {
    trigger = null;
    el.hidden = true;
    text.removeAttribute('aria-activedescendant');
  }
  function mark(next: number): void {
    at = next;
    [...el.children].forEach((row, i) => row.setAttribute('aria-selected', String(i === at)));
    if (!found.length) return;
    el.children[at].scrollIntoView({ block: 'nearest' });
    text.setAttribute('aria-activedescendant', `c-suggest-${at}`);
  }
  function accept(s: Suggestion): void {
    if (!trigger) return;
    const after = text.value.slice(trigger.to);
    const insert = s.text + (/^\s/.test(after) ? '' : ' ');
    text.value = text.value.slice(0, trigger.from) + insert + after;
    const caret = trigger.from + insert.length;
    text.setSelectionRange(caret, caret);
    close();
    changed();
  }

  return {
    el,
    close,
    update() {
      const next = text.selectionStart === text.selectionEnd ? triggerAt(text.value, text.selectionStart) : null;
      if (!next || next.from === dismissed) {
        if (!next) dismissed = -1;
        return close();
      }
      if (trigger && trigger.kind === next.kind && trigger.query === next.query && trigger.from === next.from) return;
      trigger = next;
      search(next);
    },
    show(kind, query, list, empty) {
      if (trigger?.kind !== kind || trigger.query !== query) return; // typed on since
      found = list;
      fill(el, ...(list.length
        ? list.map((s, i) => h('div', {
          class: 'c-hit', role: 'option', id: `c-suggest-${i}`,
          onmousedown: (e: Event) => { e.preventDefault(); accept(s); }, // before the text loses the focus
        }, h('span', {}, s.name), s.hint && h('small', {}, s.hint)))
        : [h('div', { class: 'c-heading' }, empty)]));
      el.hidden = false;
      mark(0);
    },
    key(e) {
      if (!trigger || el.hidden) return false;
      if (e.key === 'Escape') {
        dismissed = trigger.from;
        close();
      } else if (!found.length) return false;
      else if (e.key === 'ArrowDown') mark((at + 1) % found.length);
      else if (e.key === 'ArrowUp') mark((at - 1 + found.length) % found.length);
      else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        // Fully typed already: Enter sends it.
        if (e.key === 'Enter' && text.value.slice(trigger.from, trigger.to) === found[at].text) {
          close();
          return false;
        }
        accept(found[at]);
      } else return false;
      e.preventDefault();
      e.stopPropagation(); // Esc must not stop Claude as well
      return true;
    },
  };
}

export const commandRows = (commands: ChatCommand[]): Suggestion[] =>
  commands.map((c) => ({ name: `/${c.name}${c.args ? ` ${c.args}` : ''}`, hint: c.hint, text: `/${c.name}` }));
