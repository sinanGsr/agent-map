// What the popups say. Pure, unit-tested: short, plain words, never code.
import type { AgentStep } from '../../src/shared/chat';
import type { FlowNode, WireItem } from '../../src/shared/flow';
import type { MapStep } from './agentQueue';
import type { AgentTarget } from './agentTarget';

const KIND: Record<WireItem['kind'], string> = {
  title: 'title', text: 'text', input: 'field', button: 'button', image: 'picture', list: 'list', map: 'map', tabs: 'tabs', toggle: 'switch', chart: 'chart',
};
const VERB: Partial<Record<AgentStep['action'], string>> = { read: 'Reading', edit: 'Editing', create: 'Creating' };

export const clip = (s: string, most = 30) => (s.length > most ? s.slice(0, most - 1).trimEnd() + '…' : s);

export interface Scenery {
  /** The node pointed at, when it is clear which one. */
  node?: FlowNode;
  /** Name of the box the node is folded into. */
  box?: string;
  /** The node exists, but not in the part of the map being looked at. */
  away?: boolean;
}

export function say(step: MapStep, target: AgentTarget, s: Scenery): string {
  if (step.action === 'think') return 'Thinking';
  if (step.action === 'search') return 'Searching the code';
  if (step.action === 'run') return 'Running a command';
  if (step.action === 'wait') return 'Answer in the chat below ↓';
  if (step.action === 'done') return 'Done';
  const verb = VERB[step.action]!;
  if (!step.file) return step.action === 'read' ? 'Reading a file' : step.action === 'create' ? 'Creating a file' : 'Editing a file';
  const name = s.node ? clip(s.node.method ? `${s.node.method} ${s.node.label}` : s.node.label) : clip(step.file.split('/').pop()!);
  const where = s.away ? ' (not in this view)' : s.box && s.node ? ` (in ${clip(s.box, 20)})` : '';
  const p = target.piece;
  if (p && step.action === 'edit') {
    const piece = KIND[p.kind] + (p.label ? `: ${clip(p.label, 24)}` : '');
    // With the exact piece marked, the name of the screen is on the card already.
    return `${p.adding ? 'Adding' : verb} ${piece}${where ? ` in ${name}${where}` : ''}`;
  }
  return `${verb} ${name}${where}`;
}

/** What a finished step leaves behind, or null when there is nothing to tell. */
export function result(step: MapStep): string | null {
  if (step.ok === false) return 'That did not work';
  if (step.action !== 'edit' && step.action !== 'create') return null;
  const parts = [step.added ? `+${step.added}` : '', step.removed ? `−${step.removed}` : ''].filter(Boolean);
  if (parts.length) return parts.join(' ');
  return step.lines ? `${step.lines} ${step.lines === 1 ? 'line' : 'lines'} changed` : null;
}

export const nameOfPiece = (w: WireItem) => KIND[w.kind] + (w.label ? `: ${clip(w.label, 24)}` : '');
