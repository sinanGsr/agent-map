// Which files a file can see, in a fixed order. With barrel files (`export 'everything.dart'`) every file sees
// every other one. A list for each would be "files x files" in size, so long lists are shared, not copied.

/** Shorter lists are cheaper to copy than to look up one by one. */
export const SHARE_FROM = 16;

export interface Part {
  at: Map<string, number>;
  offset: number;
}

export class Sight {
  /** The file itself, and what it sees through short lists. */
  readonly own = new Map<string, number>();
  readonly shared: Part[] = [];
  /** Only seen because they implement one of the many classes of a long list: no sign that this file uses them. */
  readonly loose = new Set<string>();
  private size = 0;

  constructor(private readonly self: string) {
    this.see(self);
  }

  /** A file keeps the place where it was added first. */
  add(files: readonly string[], index: (files: readonly string[]) => Map<string, number>): void {
    if (files.length >= SHARE_FROM) {
      this.shared.push({ at: index(files), offset: this.size });
      this.size += files.length;
    } else {
      for (const f of files) this.see(f);
    }
  }

  addLoose(files: readonly string[], index: (files: readonly string[]) => Map<string, number>): void {
    for (const f of files) if (!this.own.has(f)) this.loose.add(f);
    this.add(files, index);
  }

  see(file: string): void {
    if (!this.own.has(file)) this.own.set(file, this.size++);
  }

  copy(): Sight {
    const out = new Sight(this.self);
    for (const [f, at] of this.own) out.own.set(f, at);
    for (const f of this.loose) out.loose.add(f);
    out.shared.push(...this.shared);
    out.size = this.size;
    return out;
  }

  /** Place in the order, undefined when it cannot be seen. The file itself comes first. */
  at(file: string): number | undefined {
    if (file === this.self) return 0;
    let best = this.own.get(file);
    for (const p of this.shared) {
      const at = p.at.get(file);
      if (at !== undefined && (best === undefined || at + p.offset < best)) best = at + p.offset;
    }
    return best;
  }

  /** In no order, and a file may come twice. */
  *files(): Generator<string> {
    yield* this.own.keys();
    for (const p of this.shared) yield* p.at.keys();
  }
}
