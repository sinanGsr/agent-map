// Which agents of Claude get a cursor of their own, and how cursors on one card make room for each other.
// Pure, unit-tested. The drawing is in agentTeam.ts.
import type { ChatAgent } from '../../src/shared/chat';
import { clip } from './agentWords';

/** More pointers than this and nobody can follow any of them. The edits of the others are shown all the same. */
export const MAX_CURSORS = 6;
const NAME_MAX = 22;

export const shortName = (a: ChatAgent): string => clip(a.name.trim() || a.kind || 'Agent', NAME_MAX);

/** Agents to add to the ones that have a cursor. Nobody loses a cursor to a newer agent. */
export function newcomers(agents: ChatAgent[], shown: Iterable<string>): ChatAgent[] {
  const has = new Set(shown);
  return agents.filter((a) => a.status === 'running' && !has.has(a.id)).slice(0, Math.max(0, MAX_CURSORS - has.size));
}

/** How many cursors are already on the same spot, for each in turn. undefined: on no spot. `taken`: where Claude's own is. */
export function crowd(spots: (string | undefined)[], taken: string | undefined): number[] {
  const count = new Map<string, number>(taken === undefined ? [] : [[taken, 1]]);
  return spots.map((s) => {
    if (s === undefined) return 0;
    const n = count.get(s) ?? 0;
    count.set(s, n + 1);
    return n;
  });
}
