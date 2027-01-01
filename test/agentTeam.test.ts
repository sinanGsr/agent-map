import { describe, expect, it } from 'vitest';
import type { ChatAgent } from '../src/shared/chat';
import { crowd, MAX_CURSORS, newcomers, shortName } from '../webview/flow/agentRoster';

const agent = (id: string, status: ChatAgent['status'] = 'running', name = id): ChatAgent => ({ id, name, color: 0, status });
const ids = (list: ChatAgent[]) => list.map((a) => a.id);

describe('which agents get a cursor', () => {
  it('only running ones, once', () => {
    expect(ids(newcomers([agent('a'), agent('b', 'done'), agent('c')], ['a']))).toEqual(['c']);
  });
  it('the first ones, and another when one leaves', () => {
    const all = Array.from({ length: 9 }, (_, i) => agent(`${i}`));
    const shown = ids(newcomers(all, []));
    expect(shown).toHaveLength(MAX_CURSORS);
    expect(newcomers(all, shown)).toEqual([]);
    expect(ids(newcomers(all, shown.slice(1)))).toEqual(['0']);
  });
  it('have a short name', () => {
    expect(shortName(agent('a', 'running', 'Add a phone field to every screen')).length).toBeLessThanOrEqual(22);
    expect(shortName({ ...agent('a', 'running', ' '), kind: 'Explore' })).toBe('Explore');
  });
});

it('cursors on one card step aside for each other and for Claude', () => {
  expect(crowd(['x', 'y', undefined, 'x', 'x'], undefined)).toEqual([0, 0, 0, 1, 2]);
  expect(crowd(['x', 'y'], 'x')).toEqual([1, 0]);
});
