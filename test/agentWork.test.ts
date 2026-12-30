import { describe, expect, it } from 'vitest';
import type { MapStep } from '../webview/flow/agentQueue';
import { WorkLog } from '../webview/flow/agentWork';

const edit = (id: string, more: Partial<MapStep> = {}): MapStep => ({ id, phase: 'start', action: 'edit', file: `app/${id}.ts`, ...more });
const done: MapStep = { id: 'over', phase: 'end', action: 'done' };
const ids = (steps: MapStep[]) => steps.map((s) => s.id);

describe('the edits shown in the close-up', () => {
  it('grow with the cursor, and include edits the queue left out', () => {
    const log = new WorkLog();
    for (const id of ['a', 'b', 'c', 'd']) log.note(edit(id));
    expect(ids(log.upTo(edit('a')))).toEqual(['a']);
    expect(ids(log.upTo(edit('c')))).toEqual(['a', 'b', 'c']);
    expect(ids(log.upTo(edit('a')))).toEqual(['a', 'b', 'c']); // back at an older one: nothing disappears
  });

  it('take over later details of a step, and ignore steps that change nothing', () => {
    const log = new WorkLog();
    log.note(edit('a', { file: undefined }));
    log.note(edit('r', { action: 'read' }));
    log.note(edit('a', { after: 'x' }));
    log.note({ id: 'a', phase: 'end', action: 'edit', added: 4, ok: true });
    expect(log.upTo(edit('a'))).toEqual([{ id: 'a', phase: 'end', action: 'edit', file: 'app/a.ts', after: 'x', added: 4, ok: true }]);
  });

  it('start anew after "done", even when the next prompt was faster and uses the same ids', () => {
    const log = new WorkLog();
    log.note(edit('trail-1'));
    log.note(done);
    log.note(edit('trail-1', { file: 'app/next.ts' }));
    expect(log.upTo(edit('trail-1')).map((s) => s.file)).toEqual(['app/trail-1.ts']);
    log.finish();
    expect(log.upTo(edit('trail-1')).map((s) => s.file)).toEqual(['app/next.ts']);
    log.finish();
    expect(log.upTo(edit('trail-1'))).toEqual([]);
  });
});
