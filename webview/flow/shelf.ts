// The cards and boxes that are in the page right now. On a big map that is only what can be seen; the rest
// is built when the camera gets there, a few per frame, and taken out again when it is far behind.
import type { Rect } from './layout';

export interface Item extends Rect {
  id: string;
}

export class Shelf<T extends Item> {
  private order = new Map<string, number>();
  private waiting: T[] = [];

  /**
   * `els`: id -> element, only of what is in the page. `before`: what comes after the items in the page.
   */
  constructor(private els: Map<string, HTMLElement>, private build: (item: T) => HTMLElement, private before: () => Node) {}

  /** Another drawing. Elements still in `els` are reused: the owner has removed the outdated ones, and sorted the rest. */
  open(items: T[]): void {
    this.order = new Map(items.map((c, i) => [c.id, i]));
    this.waiting = [];
  }

  want(items: T[]): void {
    this.waiting = items.filter((c) => !this.els.has(c.id));
  }

  /** Build until the time is up. True: there is more to do. */
  work(until: number): boolean {
    while (this.waiting.length) {
      this.add(this.waiting.shift()!);
      if (performance.now() >= until) break;
    }
    return this.waiting.length > 0;
  }

  add(item: T): HTMLElement {
    const known = this.els.get(item.id);
    if (known) return known;
    const el = this.build(item);
    this.next(item.id).parentNode!.insertBefore(el, this.next(item.id));
    this.els.set(item.id, el);
    return el;
  }

  /** The Tab key goes through the page in its order, so that must be the order of the map. */
  private next(id: string): Node {
    const mine = this.order.get(id)!;
    let best: string | undefined;
    let least = Infinity;
    for (const other of this.els.keys()) {
      const at = this.order.get(other)!;
      if (at > mine && at < least) [best, least] = [other, at];
    }
    return best === undefined ? this.before() : this.els.get(best)!;
  }

  /** Take out what is not needed. Never what the user is on: the keyboard would lose its place. */
  keep(needed: (id: string) => boolean): void {
    for (const [id, el] of this.els) {
      if (needed(id) || el.contains(document.activeElement) || el.matches(':hover')) continue;
      el.remove();
      this.els.delete(id);
    }
  }
}
