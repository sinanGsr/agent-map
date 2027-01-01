import { expect, it } from 'vitest';
import type { ChangeSet, Step } from '../src/model/changeSets';
import { promptMove, promptPlace } from '../src/model/promptSteps';
import { promptTime } from '../webview/flow/promptSteps';

const set = (id: string, startedAt: number, steps: number, more: Partial<ChangeSet> = {}) =>
  ({ id, label: `Prompt ${id}`, startedAt, lastActivity: startedAt, endedAt: null, steps: Array.from({ length: steps }, () => ({}) as Step), ...more }) as ChangeSet;

const [a, b, c, d] = [set('a', 1, 2), set('b', 2, 0), set('c', 3, 1), set('d', 4, 0)];
const sets = [a, b, c, d];

it('skips prompts without a file, but not the newest one', () => {
  expect(promptPlace(sets, c)).toEqual({ label: 'Prompt c', at: 3, index: 2, total: 3, behind: true });
  expect([promptMove(sets, c, 'prev'), promptMove(sets, c, 'next')]).toEqual(['a', 'd']);
  expect(promptPlace(sets, d)).toMatchObject({ index: 3, total: 3, behind: false });
});

it('counts the one shown, even without a file', () => {
  expect(promptPlace(sets, b)).toMatchObject({ index: 2, total: 4 });
  expect([promptMove(sets, b, 'prev'), promptMove(sets, b, 'next')]).toEqual(['a', 'c']);
});

it('stops at both ends', () => {
  expect([promptMove(sets, a, 'prev'), promptMove(sets, d, 'next'), promptMove(sets, d, 'latest')]).toEqual([undefined, undefined, undefined]);
});

it('takes the last of the list as the latest, also when an older session is the busier one', () => {
  const busy = set('a', 1, 5, { lastActivity: 99 });
  expect(promptMove([busy, c, d], busy, 'latest')).toBe('d');
  expect(promptPlace([busy, c, d], busy)?.behind).toBe(true);
});

it('has no place when there is nothing to go to', () => {
  expect(promptPlace([], undefined)).toBeUndefined();
  expect(promptPlace([a], a)).toBeUndefined();
  expect(promptPlace([b, d], d)).toBeUndefined();
  expect(promptMove([], undefined, 'latest')).toBeUndefined();
});

it('knows no neighbours of a prompt that has left the list, but still the latest', () => {
  const gone = set('x', 0, 1);
  expect(promptPlace(sets, gone)).toBeUndefined();
  expect([promptMove(sets, gone, 'prev'), promptMove(sets, gone, 'next'), promptMove(sets, gone, 'latest')]).toEqual([undefined, undefined, 'd']);
});

it('shows the time today, the date before that, and the year only if it is another one', () => {
  const now = new Date(2026, 2, 3, 15, 0).getTime();
  const at = (...d: [number, number, number, number, number]) => promptTime(new Date(...d).getTime(), now, 'en-GB');
  expect(at(2026, 2, 3, 9, 5)).toBe('09:05');
  expect(at(2026, 2, 2, 23, 59)).toBe('2 Mar');
  expect(at(2025, 11, 31, 14, 20)).toBe('31 Dec 2025');
});
