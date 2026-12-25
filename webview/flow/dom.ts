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
