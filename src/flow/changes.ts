// What the file watcher saw between two scans, and how long to wait before the next one.
// Pure: no `vscode` import, so it is unit-tested.
import type { Changes } from './scan';

/** More than this (another branch, a code generator) is no faster than looking at everything. */
const MAX_LISTED = 500;
/** A watcher can miss something, or be told to ignore folders. So now and then everything is looked at. */
const FULL_EVERY_MS = 10 * 60_000;

export class ChangeLog {
  private readonly edited = new Set<string>();
  private readonly moved = new Set<string>();
  private lastFull = -Infinity;

  constructor(private readonly now: () => number = Date.now) {}

  edit(key: string): void {
    this.edited.add(key);
  }

  /** A file or folder came or went. */
  move(key: string): void {
    this.moved.add(key);
  }

  /** What changed is not known (any more): the next scan looks at everything. */
  lose(): void {
    this.lastFull = -Infinity;
  }

  /** For the scan that starts now. Undefined: look at everything. */
  take(): Changes | undefined {
    const changes = { edited: [...this.edited], moved: [...this.moved] };
    this.edited.clear();
    this.moved.clear();
    if (this.now() - this.lastFull < FULL_EVERY_MS && changes.edited.length + changes.moved.length <= MAX_LISTED) return changes;
    this.lastFull = this.now();
    return undefined;
  }
}

/** Files change in bursts while an agent works. The first edit after a pause shows up this fast. */
const RESCAN_MS = 800;
const MAX_WAIT_MS = 10_000;
/** Scanning may take at most a sixth of the time, however slow the machine is. */
const REST = 5;
const PAUSE_MS = 10_000;

export class Pace {
  private cost = 0;
  private lastEnd = -Infinity;
  /** Scans in a row without a pause between them: the agent is busy, and nobody needs each step at once. */
  private row = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** `ms`: what it took. Leave it out for a scan of everything, which says nothing about the next one. */
  scanned(ms?: number): void {
    if (ms !== undefined) this.cost = ms;
    this.row = this.now() - this.lastEnd < PAUSE_MS ? this.row + 1 : 0;
    this.lastEnd = this.now();
  }

  /** How long to collect edits before the next scan. */
  wait(): number {
    const busy = this.now() - this.lastEnd < PAUSE_MS ? RESCAN_MS * 2 ** Math.min(this.row, 2) : RESCAN_MS;
    return Math.min(MAX_WAIT_MS, Math.max(busy, this.cost * REST));
  }
}
