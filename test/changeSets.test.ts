import { describe, expect, it } from 'vitest';
import { ChangeSetStore, FS_TOOL, STALE_MS, makeLabel, mergeState, summarize } from '../src/model/changeSets';
import type { AgentEvent } from '../src/model/events';

const prompt = (ts: number, text: string, session = 'S1'): AgentEvent => ({ kind: 'prompt', ts, session, prompt: text });
const stop = (ts: number, session = 'S1'): AgentEvent => ({ kind: 'stop', ts, session });
const tool = (
  ts: number,
  name: string,
  path: string | undefined,
  extra: Partial<Extract<AgentEvent, { kind: 'tool' }>> = {},
): AgentEvent => ({ kind: 'tool', phase: 'post', ts, session: 'S1', tool: name, path, added: 0, removed: 0, ...extra });

describe('change set grouping', () => {
  it('starts a new change set per prompt and numbers the trail', () => {
    const s = new ChangeSetStore();
    s.apply(prompt(1, 'Add booking cancellation'));
    s.apply(tool(2, 'Read', 'lib/models/boat.dart'));
    s.apply(tool(3, 'Edit', 'lib/models/boat.dart', { added: 4, removed: 1 }));
    s.apply(tool(4, 'Bash', undefined));
    s.apply(stop(5));
    s.apply(prompt(6, 'Now add tests'));
    s.apply(tool(7, 'Read', 'test/boat_test.dart'));

    expect(s.sets.map((c) => c.label)).toEqual(['Add booking cancellation', 'Now add tests']);
    const [first, second] = s.sets;
    expect(first.steps.map((x) => `${x.n}. ${x.action} ${x.path}`)).toEqual([
      '1. read lib/models/boat.dart',
      '2. edit lib/models/boat.dart',
    ]);
    expect(first.steps[1]).toMatchObject({ added: 4, removed: 1 });
    expect(first.endedAt).toBe(5);
    expect(summarize(first)).toBe('edited 1');
    expect(second.steps).toHaveLength(1);
    expect(s.newest()).toBe(second);
  });

  it('takes a file changed just before the end, though the watcher is asked after it', () => {
    const s = new ChangeSetStore();
    s.apply(prompt(1000, 'p'));
    s.apply(stop(2000));
    expect(s.applyFs('change', 'by-sed.ts', 1900)).toBe(true);
    expect(s.applyFs('change', 'by-hand.ts', 2100)).toBe(false);
    expect(s.sets[0].steps.map((x) => x.path)).toEqual(['by-sed.ts']);
  });

  it('says so when a session that seemed finished goes on', () => {
    const s = new ChangeSetStore();
    s.apply(prompt(1, 'p'));
    expect(s.apply(tool(2, 'Bash', undefined))).toBe(false);
    expect(s.apply(tool(STALE_MS + 10, 'Bash', undefined))).toBe(true);
    s.apply(stop(STALE_MS + 20));
    expect(s.apply(tool(STALE_MS + 20, 'Bash', undefined))).toBe(false); // a late report from before the end
    expect(s.running(STALE_MS + 21)).toBeUndefined();
    expect(s.apply(tool(STALE_MS + 30, 'Bash', undefined))).toBe(true);
    expect(s.running(STALE_MS + 31)).toBe(s.sets[0]);
  });

  it('merges consecutive identical steps (chunked reads) but keeps the order otherwise', () => {
    const s = new ChangeSetStore();
    s.apply(prompt(1, 'p'));
    s.apply(tool(2, 'Read', 'a.ts'));
    s.apply(tool(3, 'Read', 'a.ts'));
    s.apply(tool(4, 'Edit', 'a.ts', { added: 1 }));
    s.apply(tool(5, 'Edit', 'a.ts', { added: 2 }));
    s.apply(tool(6, 'Read', 'a.ts'));
    expect(s.sets[0].steps.map((x) => [x.n, x.action, x.added])).toEqual([
      [1, 'read', 0],
      [2, 'edit', 3],
      [3, 'read', 0],
    ]);
  });

  it('tells created from overwritten using the PreToolUse existence check', () => {
    const s = new ChangeSetStore();
    s.apply(prompt(1, 'p'));
    s.apply({ ...tool(2, 'Write', 'new.ts', { id: 'a', existed: false }), phase: 'pre' });
    s.apply(tool(3, 'Write', 'new.ts', { id: 'a' }));
    s.apply({ ...tool(4, 'Write', 'old.ts', { id: 'b', existed: true }), phase: 'pre' });
    s.apply(tool(5, 'Write', 'old.ts', { id: 'b' }));
    s.apply(tool(6, 'Write', 'unknown.ts', { id: 'c' })); // no pre seen: assume edit
    s.apply(tool(7, 'Edit', 'new.ts'));
    const files = Object.fromEntries(s.sets[0].files);
    expect(files).toEqual({ 'new.ts': 'created', 'old.ts': 'edited', 'unknown.ts': 'edited' });
    expect(summarize(s.sets[0])).toBe('edited 2, created 1');
  });

  it('keeps sessions in separate change sets', () => {
    const s = new ChangeSetStore();
    s.apply(prompt(1, 'first terminal', 'A'));
    s.apply(prompt(2, 'second terminal', 'B'));
    s.apply({ ...tool(3, 'Read', 'a.ts'), session: 'A' });
    s.apply({ ...tool(4, 'Read', 'b.ts'), session: 'B' });
    expect(s.sets.map((c) => [...c.files.keys()])).toEqual([['a.ts'], ['b.ts']]);
  });

  it('puts tool events before any prompt in an "Earlier activity" set', () => {
    const s = new ChangeSetStore();
    s.apply(tool(1, 'Read', 'a.ts'));
    expect(s.sets[0].label).toBe('Earlier activity');
  });

  it('closes the previous set when a new prompt arrives without Stop', () => {
    const s = new ChangeSetStore();
    s.apply(prompt(1, 'p1'));
    s.apply(prompt(5, 'p2'));
    expect(s.sets[0].endedAt).toBe(5);
    expect(s.sets[1].endedAt).toBeNull();
  });

  it('drops the oldest sets past the cap', () => {
    const s = new ChangeSetStore(3);
    for (let i = 0; i < 5; i++) s.apply(prompt(i, `p${i}`));
    expect(s.sets.map((c) => c.label)).toEqual(['p2', 'p3', 'p4']);
  });
});

describe('file watcher attribution', () => {
  it('attributes deletes and unexplained creates to the running set', () => {
    const s = new ChangeSetStore();
    s.apply(prompt(1, 'p'));
    s.apply(tool(2, 'Edit', 'a.ts'));
    expect(s.applyFs('change', 'a.ts', 3)).toBe(false); // already explained by Edit
    expect(s.applyFs('delete', 'old.ts', 4)).toBe(true); // `rm` in Bash
    expect(s.applyFs('create', 'gen.g.dart', 5)).toBe(true); // code generator
    const set = s.sets[0];
    expect(set.files.get('old.ts')).toBe('deleted');
    expect(set.steps.at(-1)).toMatchObject({ action: 'create', path: 'gen.g.dart', tool: FS_TOOL });
  });

  it('ignores the watcher when Claude is not working', () => {
    const s = new ChangeSetStore();
    s.apply(prompt(1, 'p'));
    s.apply(stop(2));
    expect(s.applyFs('change', 'a.ts', 3)).toBe(false);
  });

  it('treats a set with no hook event for 5 minutes as finished (interrupted, no Stop)', () => {
    const s = new ChangeSetStore();
    s.apply(prompt(0, 'p'));
    expect(s.running(60_000)).toBeDefined();
    expect(s.running(6 * 60_000)).toBeUndefined();
  });
});

describe('helpers', () => {
  it('shortens labels at a word boundary', () => {
    const long = 'Add booking cancellation with a refund policy that depends on how many days are left before the trip';
    const label = makeLabel(long);
    expect(label.length).toBeLessThanOrEqual(81);
    expect(label.endsWith('…')).toBe(true);
    expect(label).not.toMatch(/ …$/);
    expect(makeLabel('  multi\n line  ')).toBe('multi line');
    expect(makeLabel('')).toBe('(empty prompt)');
  });

  it('merges file states sensibly', () => {
    expect(mergeState(undefined, 'read')).toBe('read');
    expect(mergeState('edited', 'read')).toBe('edited');
    expect(mergeState('created', 'edit')).toBe('created');
    expect(mergeState('deleted', 'create')).toBe('edited');
    expect(mergeState('created', 'delete')).toBe('deleted');
  });
});
