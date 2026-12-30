// The edits of the running work, for the close-up. The queue leaves steps out when Claude is fast; what those
// changed belongs in the picture all the same, so everything is noted here as it arrives. Pure, unit-tested.
import { isEdit, merge, type MapStep } from './agentQueue';

export class WorkLog {
  /** Edits, and a 'done' step after each piece of work. The cursor may still be busy with the one before. */
  private steps: MapStep[] = [];
  /** How many of them were on the map. */
  private seen = 0;

  note(step: MapStep): void {
    if (step.action === 'done') return void this.steps.push(step);
    // Recorded steps count from 1 for every prompt, so an id only means something within one piece of work.
    const from = this.steps.map((s) => s.action).lastIndexOf('done') + 1;
    const i = this.steps.findIndex((s, at) => at >= from && s.id === step.id);
    if (i >= 0) this.steps[i] = merge(this.steps[i], step);
    else if (isEdit(step)) this.steps.push(step);
  }

  /** All edits up to this one. Never fewer than before: the cursor may come back to an older one. */
  upTo(step: MapStep): MapStep[] {
    const end = this.end();
    const i = this.steps.findIndex((s, at) => at < end && s.id === step.id);
    this.seen = Math.min(end, Math.max(this.seen, i + 1));
    return this.steps.slice(0, this.seen);
  }

  /** The oldest piece of work was shown to its end. */
  finish(): void {
    this.steps.splice(0, this.end() + 1);
    this.seen = 0;
  }

  private end(): number {
    const i = this.steps.findIndex((s) => s.action === 'done');
    return i < 0 ? this.steps.length : i;
  }
}
