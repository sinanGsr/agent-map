// Tiny DOM helpers, instead of a UI framework.

export type Child = Node | string | null | undefined | false;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : String(v));
  }
  // Text always goes in as text nodes: names come from the user's code and must never be HTML.
  for (const c of children) if (c) el.append(c);
  return el;
}
/** Replace the content of an element, skipping the children that do not apply. */
export const fill = (el: Element, ...children: Child[]) => el.replaceChildren(...children.filter((c): c is Node | string => !!c));

/**
 * The same for a panel that is drawn anew with every message: the keyboard stays on the button it was on,
 * also when that is a new element now. False: it was in here, and its button is gone.
 */
export function refill(el: Element, ...children: Child[]): boolean {
  const on = document.activeElement as HTMLElement | null;
  if (!on || on === el || !el.contains(on)) return fill(el, ...children), true;
  // Buttons may be alike ("api.ts:12" twice), so they are also counted.
  const name = (b: HTMLElement) => `${b.dataset.screen ?? ''}\n${b.getAttribute('aria-label') ?? ''}\n${b.textContent}`;
  const alike = () => [...el.querySelectorAll<HTMLElement>('button, input')].filter((b) => name(b) === name(on));
  const at = alike().indexOf(on);
  fill(el, ...children);
  const now = el.contains(on) ? on : alike()[at];
  now?.focus({ preventScroll: true });
  return !!now;
}
