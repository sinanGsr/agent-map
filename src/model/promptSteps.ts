// Going from prompt to prompt beside the replay slider: where the shown one stands, and where a button leads.
// Pure: no `vscode` import, so it is unit-tested.
import type { ChangeSet } from './changeSets';

export interface PromptPlace {
  label: string;
  /** When the prompt was sent, in ms. */
  at: number;
  /** 1-based, among the prompts that can be visited. */
  index: number;
  total: number;
  /** A newer prompt than the one shown exists, so the map does not follow Claude now. */
  behind: boolean;
}
export type PromptMove = 'prev' | 'next' | 'latest';

/**
 * A prompt that touched no file has nothing to show on the map. Two exceptions: the newest may just
 * have begun, and without the one shown there would be no place to count from.
 */
function visitable(sets: readonly ChangeSet[], shown: ChangeSet | undefined): ChangeSet[] {
  return sets.filter((s, i) => s.steps.length > 0 || s.id === shown?.id || i === sets.length - 1);
}

export function promptPlace(sets: readonly ChangeSet[], shown: ChangeSet | undefined): PromptPlace | undefined {
  const all = visitable(sets, shown);
  const i = all.findIndex((s) => s.id === shown?.id);
  if (i < 0 || all.length < 2) return undefined;
  return { label: all[i].label, at: all[i].startedAt, index: i + 1, total: all.length, behind: i < all.length - 1 };
}

/** The id of the change set to select; undefined: nothing to do. */
export function promptMove(sets: readonly ChangeSet[], shown: ChangeSet | undefined, move: PromptMove): string | undefined {
  // The last of the list, not the one with the latest activity: only selecting that one means "follow along"
  // (AgentService.select), and with two sessions an older prompt can be the busier one.
  const newest = sets.at(-1);
  if (move === 'latest') return newest?.id === shown?.id ? undefined : newest?.id;
  const all = visitable(sets, shown);
  const i = all.findIndex((s) => s.id === shown?.id);
  return i < 0 ? undefined : all[i + (move === 'next' ? 1 : -1)]?.id;
}
