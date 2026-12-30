// Claude works faster than the eye can follow. The queue gives every step a moment on the map and leaves
// out the least interesting ones, so the cursor is never far behind. Pure: the caller passes the time.
import type { AgentStep } from '../../src/shared/chat';

/** A step from the recording only knows how many lines changed, not how many were added. */
export type MapStep = AgentStep & { lines?: number };

export interface Turn {
  /** start: go there. update: the same step, now with more detail. end: it is finished. */
  kind: 'start' | 'update' | 'end';
  step: MapStep;
}

interface Entry {
  step: MapStep;
  /** When it came on the map. */
  at: number;
  updated?: boolean;
  ended?: boolean;
  endShown?: number;
}

/** With at most this many waiting, the cursor is at most about 2 s behind. */
const MAX_WAITING = 3;
/** What to leave out first. 'wait' and 'done' are never left out. */
const LEAST: AgentStep['action'][][] = [['read', 'search'], ['run'], ['edit', 'create']];
export const isEdit = (s: MapStep) => s.action === 'edit' || s.action === 'create';

/** An edit was made and must be seen; an end closes the edits before it, so it cannot be skipped either. */
const lasting = (e: Entry) => isEdit(e.step) || e.step.action === 'done';

export class AgentQueue {
  current?: Entry;
  private waiting: Entry[] = [];
  private known = new Map<string, Entry>();
  private thinking?: MapStep;

  /** Something is waiting for its moment. */
  get behind(): boolean {
    return this.waiting.length > 0;
  }

  clear(): void {
    this.current = undefined;
    this.waiting = [];
    this.known.clear();
    this.thinking = undefined;
  }

  push(step: MapStep): void {
    if (step.action === 'think') {
      if (step.phase === 'start') this.thinking = step;
      return;
    }
    if (step.action === 'done') {
      this.thinking = undefined;
      this.waiting = this.waiting.filter(lasting);
      this.waiting.push({ step, at: 0 });
      this.known.clear();
      return;
    }
    const old = this.known.get(step.id);
    if (step.phase === 'end') {
      if (!old || old.ended) return;
      old.step = merge(old.step, step);
      old.ended = true;
      // Answered before it came on the map: nothing to ask any more.
      if (step.action === 'wait') this.waiting = this.waiting.filter((e) => e !== old);
      // An edit steps aside while the user is asked. Now that it is done, come back and show it.
      if (isEdit(old.step) && step.ok !== false && old.at > 0 && old !== this.current && !this.waiting.includes(old)) {
        this.waiting.push(old);
        this.trim();
      }
      return;
    }
    this.thinking = undefined;
    if (old) {
      if (old.ended) return;
      const wasBlind = !old.step.file;
      old.step = merge(old.step, step);
      old.updated = true;
      // Shown and passed before it said which file it is about: now it is worth going there.
      if (wasBlind && step.file && old !== this.current && !this.waiting.includes(old)) this.waiting.push(old);
    } else {
      const entry: Entry = { step, at: 0 };
      this.known.set(step.id, entry);
      // The user is being asked: do not make them wait for files read before.
      if (step.action === 'wait') this.waiting = this.waiting.filter(lasting);
      this.waiting.push(entry);
    }
    this.trim();
  }

  private trim(): void {
    while (this.waiting.length > MAX_WAITING) {
      const i = LEAST.map((group) => this.waiting.findIndex((e) => group.includes(e.step.action))).find((x) => x >= 0);
      if (i === undefined) return;
      this.waiting.splice(i, 1);
    }
  }

  /** What to show now. Call until it returns null, then again after `wakeIn`. */
  next(now: number): Turn | null {
    const c = this.current;
    if (c?.updated) {
      c.updated = false;
      return { kind: 'update', step: c.step };
    }
    if (c?.ended && c.endShown === undefined && now >= this.endsAt(c)) {
      c.endShown = now;
      return { kind: 'end', step: c.step };
    }
    // Its result comes first, also when Claude is already thinking about the next thing.
    if (c?.ended && c.endShown === undefined) return null;
    if (c && now < this.freeAt(c)) return null;
    const next = this.waiting.shift();
    if (next) {
      next.at = now;
      next.updated = false;
      this.current = next;
      return { kind: 'start', step: next.step };
    }
    if (!this.canThink()) return null;
    const step: MapStep = this.thinking ?? { id: 'think', phase: 'start', action: 'think' };
    this.thinking = undefined;
    this.current = { step, at: now };
    return { kind: 'start', step };
  }

  /** Between two tools Claude thinks, whether it says so or not. An open edit is never interrupted for that. */
  private canThink(): boolean {
    const c = this.current;
    if (!c) return !!this.thinking;
    if (c.step.action === 'think') return false;
    return !!c.ended || (!!this.thinking && ['read', 'search', 'done'].includes(c.step.action));
  }

  /** Milliseconds until `next` has something new. undefined: not before the next push. */
  wakeIn(now: number): number | undefined {
    const c = this.current;
    if (!c) return this.waiting.length || this.thinking ? 0 : undefined;
    if (c.ended && c.endShown === undefined) return Math.max(0, this.endsAt(c) - now);
    return this.waiting.length || this.canThink() ? Math.max(0, this.freeAt(c) - now) : undefined;
  }

  /** Alone, an edit gets time to be watched. With more waiting everything is brisk. */
  private endsAt(c: Entry): number {
    return c.at + (this.waiting.length ? 450 : isEdit(c.step) ? 1200 : 600);
  }
  private freeAt(c: Entry): number {
    const hurry = this.waiting.length > 0;
    if (c.endShown !== undefined) return Math.max(c.at + 500, c.endShown + (hurry ? 120 : 900));
    return c.at + (c.step.action === 'think' ? 0 : 500);
  }
}

/** Details that are missing in the newer message are still true. */
export function merge(old: MapStep, step: MapStep): MapStep {
  return { ...old, ...Object.fromEntries(Object.entries(step).filter(([, v]) => v !== undefined)) } as MapStep;
}
