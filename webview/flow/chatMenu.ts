// A button that opens a menu above it. Used for the mode, the model, "+" and earlier chats.
import { icon } from './chatIcons';
import { fill, h, type Child } from './dom';

export type MenuRow =
  | { heading: string }
  /** `checked` undefined: an action, not a choice. */
  | { name: string; hint?: string; checked?: boolean; disabled?: boolean; pick(): void };

export interface Menu {
  el: HTMLElement;
  button: HTMLButtonElement;
  /** The rows changed: draw them again if the menu is open. */
  refresh(): void;
}

export interface MenuOptions {
  button: HTMLButtonElement;
  label: string;
  rows(): MenuRow[];
  opened?(): void;
  /** Focus goes back to the text after a choice. */
  picked(): void;
  right?: boolean;
}

export function createMenu(o: MenuOptions): Menu {
  const { button } = o;
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  const menu = h('div', { class: `c-menu${o.right ? ' right' : ''}`, role: 'menu', 'aria-label': o.label });
  menu.hidden = true;
  const el = h('div', { class: 'c-picker' }, button, menu);
  const items = () => [...menu.querySelectorAll<HTMLButtonElement>('button:enabled')];

  function draw(): void {
    fill(menu, ...o.rows().map((r): Child => 'heading' in r
      ? h('div', { class: 'c-heading', role: 'presentation' }, r.heading)
      : h('button', {
        type: 'button', tabindex: -1, disabled: r.disabled,
        role: r.checked === undefined ? 'menuitem' : 'menuitemradio', 'aria-checked': r.checked === undefined ? undefined : String(r.checked),
        onclick: () => {
          toggle(false);
          r.pick();
          o.picked();
        },
      }, h('span', {}, r.name, r.hint && h('small', {}, r.hint)), r.checked !== undefined && icon('check'))));
  }
  const outside = (e: Event) => {
    if (!el.contains(e.target as Node)) toggle(false);
  };
  function toggle(open: boolean): void {
    if (open) draw();
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    // Capture: the map stops some of these events before they reach the window.
    if (open) {
      window.addEventListener('pointerdown', outside, true);
      (menu.querySelector<HTMLButtonElement>('[aria-checked=true]') ?? items()[0])?.focus();
      o.opened?.();
    } else window.removeEventListener('pointerdown', outside, true);
  }
  button.addEventListener('click', () => toggle(menu.hidden));
  el.addEventListener('focusout', (e) => {
    if (!menu.hidden && e.relatedTarget && !el.contains(e.relatedTarget as Node)) toggle(false);
  });
  el.addEventListener('keydown', (e) => {
    if (menu.hidden) return;
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.stopPropagation(); // closes the menu, does not stop Claude
      toggle(false);
      button.focus();
    } else if (!all.length) return;
    else if (e.key === 'ArrowDown') all[(at + 1) % all.length].focus();
    else if (e.key === 'ArrowUp') all[(at - 1 + all.length) % all.length].focus();
    else if (e.key === 'Home') all[0].focus();
    else if (e.key === 'End') all.at(-1)!.focus();
    else return;
    e.preventDefault();
  });
  return {
    el,
    button,
    refresh() {
      if (menu.hidden) return;
      const at = items().indexOf(document.activeElement as HTMLButtonElement);
      const focused = menu.contains(document.activeElement) || document.activeElement === button;
      draw();
      if (focused) (items()[at] ?? menu.querySelector<HTMLButtonElement>('[aria-checked=true]') ?? items()[0])?.focus();
    },
  };
}
