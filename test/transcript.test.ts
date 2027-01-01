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

  it('does not take a command that Claude Code answers itself for work', () => {
    const typed = (n: number, name: string) => user(n, `<command-name>/${name}</command-name><command-message>${name}</command-message><command-args></command-args>`);
    const store = read(
      user(0, 'Go'), end(1),
      typed(2, 'model'), user(3, '<local-command-stdout>Set model</local-command-stdout>'),
      typed(4, 'usage'), { type: 'system', subtype: 'local_command', timestamp: at(5), content: '<local-command-stdout></local-command-stdout>' },
      user(6, '<bash-input>ls</bash-input>'), user(7, '<bash-stdout>a.ts</bash-stdout><bash-stderr></bash-stderr>'),
    );
    expect(store.sets.map((s) => s.label)).toEqual(['Go']);
    expect(store.running(Date.parse(at(8)))).toBeUndefined();
  });

  it('keeps commands that Claude works on, by the name the user typed', () => {
    const store = read(
      user(0, '<command-message>fix</command-message><command-name>/fix</command-name><command-args>login</command-args>'), user(1, 'the text of the command', { isMeta: true }),
      call(2, 'a', 'Read', { file_path: '/app/a.ts' }), answer(3, 'a'), end(4),
      user(5, '<bash-input>npm test</bash-input><bash-stdout>1 failed</bash-stdout><bash-stderr></bash-stderr>'), call(6, 'b', 'Read', { file_path: '/app/b.ts' }), answer(7, 'b'),
    );
    expect(store.sets.map((s) => [s.label, s.steps.length])).toEqual([['/fix login', 1], ['! npm test', 1]]);
  });

  it('is at work again when a background agent wakes Claude after its answer', () => {
    const lines = [user(0, 'Go'), end(1), user(2, '<task-notification>done</task-notification>'), call(3, 'a', 'Bash', { command: 'sed' })];
    expect(read(...lines).running(Date.parse(at(4)))?.label).toBe('Go');
    expect(read(...lines, answer(4, 'a'), end(5)).running(Date.parse(at(6)))).toBeUndefined();
  });

  it('survives cut and unknown lines', () => {
    expect(read('ser","message":{}}', '', 'null', '[]', { type: 'user' }, { type: 'new-thing', timestamp: at(0), message: {} }).sets).toEqual([]);
  });
});
