import { describe, expect, it } from 'vitest';
import { Changes, stateOf, TEXT_MAX, type ChangeHost, type FileState, type Hunk } from '../src/chat/changes';
import type { ChangedFile, ChangeText } from '../src/shared/chat';

const A = '/ws/a.ts';
const bytes = (text: string) => new TextEncoder().encode(text);
const hunk = (at: number, ...lines: string[]): Hunk => ({ oldStart: at, newStart: at, lines });

function setup(files: Record<string, string | Uint8Array> = {}) {
  const disk = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? bytes(v) : v]));
  const t = {
    disk, notices: [] as string[], asked: [] as string[][], texts: [] as ChangeText[], lists: [] as ChangedFile[][],
    busy: false, dirty: new Set<string>(), yes: true, onConfirm: () => {}, fail: '', trashed: [] as string[], locked: false,
  };
  const host: ChangeHost = {
    read: (abs): FileState => (t.locked ? { kind: 'opaque', why: 'locked' } : disk.has(abs) ? stateOf(disk.get(abs)!) : { kind: 'missing' }),
    write: async (abs, b) => { if (t.fail) throw new Error(t.fail); disk.set(abs, b); },
    trash: async (abs) => { if (t.fail) throw new Error(t.fail); t.trashed.push(abs); disk.delete(abs); },
    dirty: (abs) => t.dirty.has(abs),
    busy: () => t.busy,
    confirm: async (names) => { t.asked.push(names); t.onConfirm(); return t.yes; },
    resolve: (p) => p,
    name: (abs) => abs.replace('/ws/', ''),
    file: (abs) => abs.slice(1),
    notice: (text) => t.notices.push(text),
    post: (m) => void (m.type === 'chatChanges' ? t.lists.push(m.files) : m.type === 'chatChangeText' && t.texts.push(m.text)),
  };
  const c = new Changes(host);
  const put = (text: string, abs = A) => void disk.set(abs, bytes(text));
  const text = (abs = A) => (disk.has(abs) ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(disk.get(abs)) : undefined);
  const end = (id: string, hunks: Hunk[] | undefined, more: { originalFile?: string | null; type?: string; tool?: string; input?: object; ok?: boolean } = {}) => {
    const { tool = 'Edit', input = {}, ok = true, ...result } = more;
    c.end({ id, tool, ok, input: input as never, result: hunks && { originalFile: null, ...result, structuredPatch: hunks }, added: 1, removed: 1 });
  };
  /** An edit as it should go: seen before, written, reported. */
  const edit = (id: string, after: string, ...hunks: Hunk[]) => { c.start(id, 'Edit', A); put(after); end(id, hunks); };
  const list = () => (c.message() as { files: ChangedFile[] }).files;
  const discard = () => c.discard(list().map((f) => f.id));
  return Object.assign(t, { c, put, text, end, edit, list, discard });
}

const TWO = hunk(1, ' one', '-two', '+2', ' three');

describe('the text before Claude', () => {
  it('is the snapshot, byte for byte, although the patch has plain newlines', async () => {
    const before = '\ufeffone\r\ntwo\r\nthree\r\n';
    const t = setup({ [A]: before });
    t.edit('t1', '\ufeffone\r\n2\r\nthree\r\n', TWO);
    expect(t.list()).toEqual([{ id: expect.any(String), name: 'a.ts', file: 'ws/a.ts', state: 'edited', added: 1, removed: 1 }]);
    expect((await t.discard())?.names).toEqual(['a.ts']);
    expect(t.text()).toBe(before);
    expect(t.list()).toEqual([]);
    expect(t.asked).toEqual([]);
  });

  it('comes from originalFile when we looked too late, with the line ends and BOM of the file', async () => {
    const t = setup({ [A]: '\ufeffone\r\n2\r\nthree\r\n' });
    t.c.start('t1', 'Edit', A);
    t.end('t1', [TWO], { originalFile: 'one\ntwo\nthree\n' });
    await t.discard();
    expect(t.text()).toBe('\ufeffone\r\ntwo\r\nthree\r\n');
  });

  it('is worked out backwards when we looked too late and originalFile is null', async () => {
    const t = setup({ [A]: 'one\r\n2\r\nthree' });
    t.c.start('t1', 'Edit', A);
    t.end('t1', [TWO]);
    expect(t.list()[0].stuck).toBeUndefined();
    await t.discard();
    // The end of the file is part of the patch and has no newline: not certain without a marker.
    const u = setup({ [A]: 'one\n2' });
    u.c.start('t1', 'Edit', A);
    u.end('t1', [hunk(1, ' one', '-two', '+2')]);
    expect(u.list()[0].stuck).toContain('not certain');
    const v = setup({ [A]: 'one\n2' });
    v.c.start('t1', 'Edit', A);
    v.end('t1', [hunk(1, ' one', '-two', '+2', '\\ No newline at end of file')]);
    await v.discard();
    expect(v.text()).toBe('one\ntwo\n');
    expect(t.text()).toBe('one\r\ntwo\r\nthree');
  });

  it('is not a late snapshot that fits by chance, because lines repeat', async () => {
    const t = setup({ [A]: 'a\nb\nb\nb\nb\nz\n' }); // one b was added already
    t.c.start('t1', 'Edit', A);
    t.end('t1', [hunk(1, ' a', '+b', ' b', ' b', ' b')]);
    await t.discard();
    expect(t.text()).toBe('a\nb\nb\nb\nz\n');
  });

  it('is unknown, and cannot be discarded, when nothing fits', async () => {
    const t = setup({ [A]: 'x\r\ny\n' });
    t.c.start('t1', 'Edit', A);
    t.end('t1', [TWO], { originalFile: 'something else' });
    expect(t.list()[0]).toMatchObject({ added: 1, removed: 1, stuck: expect.stringContaining('not certain') });
    expect(await t.discard()).toBeUndefined();
    expect(t.text()).toBe('x\r\ny\n');
    expect(t.notices[0]).toContain('a.ts was not discarded');
    expect(t.list()).toHaveLength(1);
  });

  it('is unknown when one line without an end is left, because nothing tells the line ends of the others', async () => {
    for (const more of [{}, { originalFile: 'one\ntwo\n' }]) {
      const t = setup({ [A]: 'x' }); // was "one\r\ntwo\r\n"
      t.c.start('t1', 'Edit', A);
      t.end('t1', [hunk(1, '-one', '-two', '+x', '\\ No newline at end of file')], more);
      expect(t.list()[0].stuck).toContain('not certain');
    }
  });

  it('lists an edit that only took the newline at the end, also when we looked too late', async () => {
    const t = setup({ [A]: 'one\ntwo' });
    t.c.start('t1', 'Edit', A);
    t.end('t1', [hunk(1, ' one', '-two', '+two', '\\ No newline at end of file')]);
    await t.discard();
    expect(t.text()).toBe('one\ntwo\n');
  });

  it('contains what the user typed while Claude waited for permission', async () => {
    const t = setup({ [A]: 'one\ntwo\nthree\n4\n5\n6\n' });
    t.c.start('t1', 'Edit', A);
    t.put('one\ntwo\nthree\n4\n5\nmine\n');
    t.c.ready('t1');
    t.put('one\n2\nthree\n4\n5\nmine\n');
    t.end('t1', [TWO]);
    await t.discard();
    expect(t.text()).toBe('one\ntwo\nthree\n4\n5\nmine\n');
  });

  it('without a patch is the snapshot, if it is not the text after', async () => {
    const t = setup({ [A]: '{1}', '/ws/b.ts': 'old\n', '/ws/c.ts': 'new\n' });
    t.c.start('n', 'NotebookEdit', A);
    t.put('{2}');
    t.end('n', undefined, { tool: 'NotebookEdit' });
    for (const [id, abs] of [['b', '/ws/b.ts'], ['c', '/ws/c.ts']]) {
      t.c.start(id, 'Edit', abs);
      t.put('new\n', abs);
      t.end(id, undefined, { input: { old_string: 'old', new_string: 'new' } });
    }
    expect(t.list().map((f) => !!f.stuck)).toEqual([false, false, true]);
    await t.discard();
    expect([t.text(), t.text('/ws/b.ts'), t.text('/ws/c.ts')]).toEqual(['{1}', 'old\n', 'new\n']);
  });
});

describe('several edits', () => {
  it('keep the first text; back to it, the file is gone from the list', async () => {
    const t = setup({ [A]: 'one\ntwo\nthree\n' });
    t.edit('t1', 'one\n2\nthree\n', TWO);
    t.edit('t2', 'one\n2\n3\n', hunk(1, ' one', ' 2', '-three', '+3'));
    expect(t.list()).toMatchObject([{ added: 2, removed: 2 }]);
    t.edit('t3', 'one\ntwo\nthree\n', hunk(1, ' one', '-2', '-3', '+two', '+three'));
    expect(t.list()).toEqual([]);
    expect(t.lists.at(-1)).toEqual([]);
  });

  it('right after each other are both undone, with a good snapshot', async () => {
    const t = setup({ [A]: 'one\ntwo\nthree\n4\n5\n6\n7\n8\n' });
    t.c.start('t1', 'Edit', A);
    t.c.start('t2', 'Edit', A);
    t.put('one\n2\nthree\n4\n5\n6\n7\neight\n');
    t.end('t1', [TWO]);
    t.end('t2', [hunk(5, ' 5', ' 6', ' 7', '-8', '+eight')]);
    await t.discard();
    expect(t.asked).toEqual([]);
    expect(t.text()).toBe('one\ntwo\nthree\n4\n5\n6\n7\n8\n');
  });

  it('right after each other are both undone, although we saw neither in time', async () => {
    const t = setup({ [A]: 'one\n2\nthree\n4\n5\n6\n7\neight\n' });
    t.c.start('t1', 'Edit', A);
    t.end('t1', [TWO]);
    t.c.start('t2', 'Edit', A);
    t.end('t2', [hunk(5, ' 5', ' 6', ' 7', '-8', '+eight')]);
    await t.discard();
    expect(t.text()).toBe('one\ntwo\nthree\n4\n5\n6\n7\n8\n');
  });

  it('do not bring back what the user kept meanwhile', async () => {
    const t = setup({ [A]: 'one\ntwo\nthree\n4\n5\n6\n7\n8\n' });
    t.c.start('t1', 'Edit', A);
    t.c.start('t2', 'Edit', A); // still sees the text before the first edit
    t.put('one\n2\nthree\n4\n5\n6\n7\n8\n');
    t.end('t1', [TWO]);
    t.c.keep([t.list()[0].id]);
    expect(t.list()).toEqual([]);
    t.put('one\n2\nthree\n4\n5\n6\n7\neight\n// formatted\n');
    t.end('t2', [hunk(5, ' 5', ' 6', ' 7', '-8', '+eight')]);
    await t.discard();
    expect(t.text()).toBe('one\n2\nthree\n4\n5\n6\n7\n8\n');
  });

  it('failed and unknown ones change nothing', () => {
    const t = setup({ [A]: 'one\n' });
    t.c.start('t1', 'Edit', A);
    t.end('t1', undefined, { ok: false });
    t.c.start('t2', 'Read', A);
    t.end('t2', undefined);
    t.end('never started', [TWO]);
    expect(t.list()).toEqual([]);
    expect(t.lists).toEqual([]);
  });
});

describe('created files', () => {
  const create = { type: 'create', tool: 'Write', input: { content: 'new\n' } };

  it.each([['in time', false], ['too late', true]])('go to the trash, seen %s', async (_, late) => {
    const t = setup(late ? { [A]: 'new\n' } : {});
    t.c.start('t1', 'Write', A);
    t.put('new\n');
    t.end('t1', [], create);
    expect(t.list()[0]).toMatchObject({ state: 'created', added: 1, removed: 0 });
    const done = await t.discard();
    expect(t.trashed).toEqual([A]);
    await done!.undo();
    expect(t.text()).toBe('new\n');
    expect(t.list()[0]).toMatchObject({ state: 'created' });
  });

  it('stay when the trash does not work', async () => {
    const t = setup();
    t.c.start('t1', 'Write', A);
    t.put('new\n');
    t.end('t1', [], create);
    t.fail = 'no trash';
    expect(await t.discard()).toBeUndefined();
    expect(t.text()).toBe('new\n');
    expect(t.notices[0]).toContain('could not be moved to the trash, so it was not deleted. no trash');
    expect(t.list()).toHaveLength(1);
  });

  it('are not taken for new when they had a text or were empty', async () => {
    const t = setup({ [A]: 'precious\n', '/ws/b.ts': '' });
    for (const [id, abs] of [['a', A], ['b', '/ws/b.ts']]) {
      t.c.start(id, 'Write', abs);
      t.put('new\n', abs);
      t.end(id, [], create);
    }
    await t.discard();
    expect(t.trashed).toEqual([]);
    expect([t.text(), t.text('/ws/b.ts')]).toEqual(['new\n', '']);
    expect(t.list()).toMatchObject([{ stuck: expect.any(String) }]);
  });
});

describe('files we cannot put back', () => {
  it('lists other encodings, large and unreadable files with the reason', async () => {
    const t = setup({ [A]: new Uint8Array([0xff, 0xfe, 0x41, 0]), '/ws/b.ts': 'x'.repeat(TEXT_MAX + 1) });
    for (const [id, abs] of [['a', A], ['b', '/ws/b.ts'], ['c', '/ws/c.ts']]) {
      t.locked = id === 'c';
      t.c.start(id, 'Write', abs);
      t.locked = false;
      t.put('y\n', abs);
      t.end(id, [], { type: 'update', tool: 'Write', input: { content: 'y\n' } });
    }
    expect(t.list().map((f) => f.stuck)).toEqual(['Not a plain text file.', 'Larger than 1 MB.', 'locked']);
    t.c.show(t.list()[1].id);
    expect(t.texts.at(-1)).toMatchObject({ before: null, after: null, note: 'Larger than 1 MB.' });
    expect(await t.discard()).toBeUndefined();
    expect(t.text()).toBe('y\n');
  });
});

describe('discard', () => {
  const changed = () => {
    const t = setup({ [A]: 'one\ntwo\nthree\n' });
    t.edit('t1', 'one\n2\nthree\n', TWO);
    return t;
  };

  it('asks before it throws away what the user typed after Claude', async () => {
    const t = changed();
    t.put('one\n2\nmine\n');
    t.yes = false;
    expect(await t.discard()).toBeUndefined();
    expect(t.text()).toBe('one\n2\nmine\n');
    t.yes = true;
    const done = await t.discard();
    expect(t.asked).toEqual([['a.ts'], ['a.ts']]);
    expect(t.text()).toBe('one\ntwo\nthree\n');
    await done!.undo();
    expect(t.text()).toBe('one\n2\nmine\n');
  });

  it('asks also when the user typed between two edits of Claude', async () => {
    const t = changed();
    t.put('one\n2\nthree\nmine\n');
    t.edit('t2', 'one\n2\n3\nmine\n', hunk(1, ' one', ' 2', '-three', '+3', ' mine'));
    await t.discard();
    expect(t.asked).toHaveLength(1);
  });

  it('writes nothing when the file changed while it asked', async () => {
    const t = changed();
    t.put('one\n2\nmine\n');
    t.onConfirm = () => t.put('one\n2\nmine too\n');
    expect(await t.discard()).toBeUndefined();
    expect(t.text()).toBe('one\n2\nmine too\n');
    expect(t.notices[0]).toContain('edited in the meantime');
  });

  it('writes nothing while Claude works, over unsaved text, or for an unknown id', async () => {
    const t = changed();
    t.busy = true;
    await t.discard();
    t.busy = false;
    t.dirty.add(A);
    await t.discard();
    expect(t.notices).toEqual([expect.stringContaining('still working'), expect.stringContaining('Save or undo your own changes first')]);
    t.dirty.clear();
    expect(await t.c.discard([A, 'x'])).toBeUndefined();
    expect(t.text()).toBe('one\n2\nthree\n');
    expect(t.list()).toHaveLength(1);
  });

  it('keeps a file listed that could not be written', async () => {
    const t = changed();
    t.fail = 'EACCES';
    expect(await t.discard()).toBeUndefined();
    expect(t.notices[0]).toContain('EACCES');
    expect(t.list()).toHaveLength(1);
  });

  it('runs once for a double click', async () => {
    const t = changed();
    const [first, second] = await Promise.all([t.discard(), t.discard()]);
    expect([!!first, !!second]).toEqual([true, false]);
  });

  it('does not undo over newer text', async () => {
    const t = changed();
    const done = await t.discard();
    t.put('newer\n');
    await done!.undo();
    expect(t.text()).toBe('newer\n');
    expect(t.list()).toEqual([]);
    expect(t.notices[0]).toContain('edited in the meantime');
  });
});

describe('the review', () => {
  it('gets the text, and again when Claude changes it and when the turn ends', () => {
    const t = setup({ [A]: 'one\r\ntwo\r\nthree\r\n' });
    t.edit('t1', 'one\r\n2\r\nthree\r\n', TWO);
    expect(t.texts).toEqual([]);
    const { id } = t.list()[0];
    t.c.show(id);
    expect(t.texts).toEqual([{ id, before: 'one\ntwo\nthree\n', after: 'one\n2\nthree\n' }]);
    t.edit('t2', 'one\r\n2\r\n3\r\n', hunk(1, ' one', ' 2', '-three', '+3'));
    t.c.turnEnd();
    expect(t.texts).toHaveLength(3);
    t.c.show(null);
    t.c.turnEnd();
    expect(t.texts).toHaveLength(3);
  });

  it('notices at the end of the turn that a command undid or deleted it', () => {
    const t = setup({ [A]: 'one\ntwo\nthree\n' });
    t.edit('t1', 'one\n2\nthree\n', TWO);
    t.c.show(t.list()[0].id);
    t.disk.delete(A);
    t.c.turnEnd();
    expect(t.texts.at(-1)).toMatchObject({ after: null });
    expect(t.list()).toMatchObject([{ added: 0, removed: 3 }]);
    t.put('one\ntwo\nthree\n');
    t.c.turnEnd();
    expect(t.list()).toEqual([]);
  });
});

describe('found in the safety review', () => {
  const TABS = hunk(1, ' x', '-  foo', '+  bar', ' y'); // Claude Code shows a leading tab as two spaces

  it('puts tabs back as tabs', async () => {
    const t = setup({ [A]: 'x\n\tfoo\ny\n' });
    t.edit('t1', 'x\n\tbar\ny\n', TABS);
    expect(t.list()[0].stuck).toBeUndefined();
    await t.discard();
    expect(t.text()).toBe('x\n\tfoo\ny\n');
    expect(t.asked).toEqual([]);
  });

  it('does not write spaces where there may have been a tab', async () => {
    const t = setup({ [A]: 'x\nbar\ny\n' });
    t.c.start('t1', 'Edit', A);
    t.end('t1', [hunk(1, ' x', '-  foo', '+bar', ' y')], { input: { old_string: '\tfoo', new_string: 'bar' } });
    expect(t.list()[0].stuck).toBeTruthy();
    await t.discard();
    expect(t.text()).toBe('x\nbar\ny\n');
  });

  it('asks when the user saved during the first edit, with and without a patch', async () => {
    for (const hunks of [[TWO], undefined]) {
      const t = setup({ [A]: 'one\ntwo\nthree\n4\n5\n6\n7\n' });
      t.yes = false;
      t.c.start('t1', 'Edit', A);
      const mixed = 'one\n2\nthree\n4\n5\n6\n7\nMINE\n';
      t.put(mixed);
      t.end('t1', hunks, { input: { old_string: 'two', new_string: '2' } });
      await t.discard();
      expect(t.asked).toHaveLength(1);
      expect(t.text()).toBe(mixed);
    }
  });

  it('does not list, or trash, a file when Claude wrote to another one', async () => {
    const t = setup({ [A]: 'precious' });
    t.c.start('t1', 'Write', A);
    t.end('t1', [], { tool: 'Write', type: 'create', input: { content: 'new' }, filePath: '/ws/sub/a.ts' } as never);
    expect(t.list()).toEqual([]);
    expect(t.trashed).toEqual([]);
  });

  it('lists an edit that was written although it was stopped, not one that was denied', async () => {
    const input = { old_string: 'two', new_string: '2' };
    const t = setup({ [A]: 'one\ntwo\n' });
    t.c.start('t1', 'Edit', A);
    t.put('one\n2\n');
    t.end('t1', undefined, { input, ok: false });
    expect(t.list()).toHaveLength(1);
    await t.discard();
    expect(t.text()).toBe('one\ntwo\n');
    const u = setup({ [A]: 'one\ntwo\n' });
    u.c.start('t1', 'Edit', A);
    u.put('one\ntwo\nmine\n');
    u.end('t1', undefined, { input, ok: false });
    expect(u.list()).toEqual([]);
  });

  it('writes nothing while an edit is still open, also outside of a turn', async () => {
    const t = setup({ [A]: 'one\ntwo\nthree\n' });
    t.edit('t1', 'one\n2\nthree\n', TWO);
    t.c.start('t2', 'Edit', A);
    await t.discard();
    expect(t.text()).toBe('one\n2\nthree\n');
    expect(t.notices).toHaveLength(1);
  });
});

describe('a change made by a command', () => {
  const was = (text: string) => stateOf(bytes(text));

  it('is listed and can be discarded, also when the file was deleted', async () => {
    const t = setup({ [A]: 'one\n' });
    t.c.baseline();
    t.put('2\n');
    t.c.command(A, was('one\n'), false);
    t.c.command('/ws/gone.ts', was('x\n'), false);
    expect(t.list()).toMatchObject([{ name: 'a.ts', state: 'edited', added: 1, removed: 1 }, { name: 'gone.ts', state: 'deleted', removed: 1 }]);
    await t.discard();
    expect([t.text(), t.text('/ws/gone.ts'), t.asked]).toEqual(['one\n', 'x\n', []]);
  });

  it('starts again from what the user kept, in the middle of a turn', async () => {
    const t = setup({ [A]: 'one\n' });
    t.c.baseline();
    t.put('2\n');
    t.c.command(A, was('one\n'), false);
    t.c.keep(t.list().map((f) => f.id));
    t.c.command(A, was('one\n'), false); // looked at again, nothing new
    expect(t.list()).toEqual([]);
    t.put('3\n');
    t.c.command(A, was('one\n'), false);
    await t.discard();
    expect(t.text()).toBe('2\n');
  });

  it('keeps the oldest text over several messages and tools', async () => {
    const t = setup({ [A]: 'one\n' });
    t.c.baseline();
    t.put('2\n');
    t.c.command(A, was('one\n'), false);
    t.c.baseline(); // the next message
    t.put('3\n');
    t.c.command(A, was('2\n'), false);
    await t.discard();
    expect(t.text()).toBe('one\n');
    // A command, then an edit that is reported first.
    t.c.baseline();
    t.put('one\ntwo\nthree\n');
    t.edit('t1', 'one\n2\nthree\n', TWO);
    t.c.command(A, was('one\n'), false);
    await t.discard();
    expect(t.text()).toBe('one\n');
  });

  it('asks first when the user saved the file too, and never discards what is not certain', async () => {
    const t = setup({ [A]: '2\n', '/ws/b.ts': '2\n' });
    t.yes = false;
    t.c.command(A, was('one\n'), true);
    t.c.command('/ws/b.ts', undefined, false);
    await t.discard();
    expect(t.asked).toEqual([['a.ts']]);
    expect(t.list()[1].stuck).toContain('not certain');
    expect(t.text('/ws/b.ts')).toBe('2\n');
  });

  it('does not bring back what the user discarded, when a command changes the file after that', async () => {
    const t = setup({ [A]: 'one\ntwo\nthree\n' });
    t.c.baseline();
    t.edit('t1', 'one\n2\nthree\n', TWO);
    t.c.turnEnd();
    await t.discard();
    // A background task wakes Claude up: no new message, so still the same baseline.
    t.put('one\ntwo\nthree\nfour\n');
    t.c.command(A, stateOf(bytes('one\ntwo\nthree\n')), false);
    t.c.turnEnd();
    await t.discard();
    expect(t.text()).toBe('one\ntwo\nthree\n');
  });

  it('still goes back to the first text after discard and undo', async () => {
    const t = setup({ [A]: 'one\ntwo\nthree\n' });
    t.c.baseline();
    t.edit('t1', 'one\n2\nthree\n', TWO);
    t.c.turnEnd();
    await (await t.discard())!.undo();
    t.put('one\n2\nthree\nfour\n');
    t.c.command(A, stateOf(bytes('one\ntwo\nthree\n')), false);
    t.c.turnEnd();
    await t.discard();
    expect(t.text()).toBe('one\ntwo\nthree\n');
  });
});
