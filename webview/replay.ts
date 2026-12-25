// Replay: what the change set looked like after its first k steps. Pure, unit-tested.
// Uses the same merge rules as the host (model/changeSets), so at k = all steps the result
// matches the live colors exactly.
import type { FileActivity, TrailStep } from '../src/shared/messages';
import { mergeState } from '../src/model/changeSets';

export function activityUpTo(trail: readonly TrailStep[], k: number): Record<string, FileActivity> {
  const out: Record<string, FileActivity> = {};
  for (const s of trail.slice(0, Math.max(0, k))) {
    const prev = out[s.path];
    out[s.path] = {
      state: mergeState(prev?.state, s.action),
      step: s.n,
      lines: (prev?.lines ?? 0) + s.lines,
    };
  }
  return out;
}
