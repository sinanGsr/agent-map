import { describe, expect, it } from 'vitest';
import { ChangeSetStore } from '../src/model/changeSets';
import { TranscriptReader } from '../src/model/transcript';

const at = (n: number) => new Date(1_800_000_000_000 + n * 1000).toISOString();
const user = (n: number, content: unknown, more: object = {}) => ({ type: 'user', timestamp: at(n), cwd: '/app', message: { role: 'user', content }, ...more });
const call = (n: number, id: string, name: string, input: object) => ({ type: 'assistant', timestamp: at(n), cwd: '/app', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });
const answer = (n: number, id: string, toolUseResult: object = {}, is_error = false) => user(n, [{ type: 'tool_result', tool_use_id: id, is_error }], { toolUseResult });
const end = (n: number) => ({ type: 'assistant', timestamp: at(n), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] } });

function read(...lines: unknown[]) {
  const reader = new TranscriptReader('s1', { relative: (f) => (f.startsWith('/app/') ? f.slice(5) : undefined) });
  const store = new ChangeSetStore();
  for (const l of lines) for (const e of reader.line(typeof l === 'string' ? l : JSON.stringify(l))) store.apply(e);
  return store;
}

describe('session files of Claude Code', () => {
  it('become a change set per prompt, with its steps', () => {
    const store = read(
      user(0, 'Add a button'),
      call(1, 'a', 'Read', { file_path: '/app/a.ts' }), answer(2, 'a'),
      call(3, 'b', 'Edit', { file_path: '/app/a.ts', old_string: 'x', new_string: 'y' }), answer(4, 'b', { structuredPatch: [{ newStart: 1, lines: ['-x', '+y', '+z'] }] }),
      call(5, 'c', 'Write', { file_path: '/app/new.ts', content: 'x' }), answer(6, 'c', { type: 'create' }),
      end(7),
      user(8, [{ type: 'text', text: 'And another' }]),
    );
    expect(store.sets.map((s) => s.label)).toEqual(['Add a button', 'And another']);
    expect(store.sets[0].steps.map((s) => [s.action, s.path, s.added, s.removed])).toEqual([['read', 'a.ts', 0, 0], ['edit', 'a.ts', 2, 1], ['create', 'new.ts', 1, 0]]);
    expect(store.sets.map((s) => s.endedAt !== null)).toEqual([true, false]);
  });

  it('leaves out what failed, what is outside the project, and what the user did not type', () => {
    const store = read(
      user(0, 'Go'),
      user(1, 'a note by Claude Code', { isMeta: true }),
      call(2, 'a', 'Edit', { file_path: '/app/a.ts' }), answer(3, 'a', {}, true),
      call(4, 'b', 'Read', { file_path: '/etc/hosts' }), answer(5, 'b'),
    );
    expect(store.sets).toHaveLength(1);
    expect(store.sets[0].steps).toEqual([]);
  });

  it('ends when the user interrupts, without taking that for a prompt', () => {
    const store = read(user(0, 'Go'), user(1, [{ type: 'text', text: '[Request interrupted by user]' }]));
    expect(store.sets).toHaveLength(1);
    expect(store.sets[0].endedAt).not.toBeNull();
  });

  it('survives cut and unknown lines', () => {
    expect(read('ser","message":{}}', '', 'null', '[]', { type: 'user' }, { type: 'new-thing', timestamp: at(0), message: {} }).sets).toEqual([]);
  });
});
