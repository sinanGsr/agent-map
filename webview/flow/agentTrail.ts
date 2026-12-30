// Claude sessions outside the chat are only known through the recorded trail. This turns what is new in
// the trail into steps for the cursor. Pure, unit-tested.
import type { TrailStep } from '../../src/shared/messages';
import type { MapStep } from './agentQueue';

export interface Recorded {
  label: string | null;
  running: boolean;
  trail: TrailStep[];
}

export class TrailFeed {
  private key: string | undefined;
  private seen = 0;
  /** Steps of this feed are on the map, so it also has to say when the work is over. */
  private leading = false;

  /** `muted`: the chat leads. The steps count as seen, or they would all be replayed after it. */
  take(a: Recorded, muted: boolean): MapStep[] {
    const key = `${a.label}\n${a.trail[0]?.path ?? ''}`;
    const last = a.trail.at(-1)?.n ?? 0;
    const first = this.key === undefined;
    // The first step gives a known prompt its path: that is still the same prompt.
    const fresh = this.key !== key && this.key !== `${a.label}\n`;
    // Just opened: show where the agent is, not how it got there.
    if (first) this.seen = a.trail.at(-2)?.n ?? 0;
    else if (fresh || last < this.seen) this.seen = 0;
    this.key = key;
    const news = a.trail.filter((s) => s.n > this.seen);
    this.seen = last;
    if (muted) {
      this.leading = false;
      return [];
    }
    // An old prompt picked in the sidebar is history: that is what replay is for.
    const out = a.running || (this.leading && !fresh) ? news.flatMap(asSteps) : [];
    if (a.running && fresh && this.leading) {
      // Another prompt took over and nobody said that the old one ended. Its steps count from 1 again.
      this.leading = out.length > 0;
      out.unshift({ id: 'trail-done', phase: 'end', action: 'done' });
    } else if (a.running) this.leading ||= out.length > 0;
    else if (this.leading) {
      this.leading = false;
      out.push({ id: 'trail-done', phase: 'end', action: 'done' });
    }
    return out;
  }
}

/** The recording tells of a tool when it has run, so every step is over at once. */
function asSteps(s: TrailStep): MapStep[] {
  const step = asStep(s);
  return [step, { ...step, phase: 'end', ok: true }];
}

export function asStep(s: TrailStep): MapStep {
  return { id: `trail-${s.n}`, phase: 'start', action: s.action === 'delete' ? 'edit' : s.action, file: s.path, lines: s.lines || undefined };
}
