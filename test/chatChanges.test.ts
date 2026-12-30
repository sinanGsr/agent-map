import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/shared/chat';
import { changedLine, discardAll, hasNews, isExpanded, neighbor, splitName, WAIT } from '../webview/flow/chatChanges';

const file = (id: string, more: Partial<ChangedFile> = {}): ChangedFile => ({ id, name: `src/${id}.ts`, state: 'edited', added: 1, removed: 0, ...more });

it('splits a path into name and folder', () => {
  expect(splitName('server/routes/users.js')).toEqual({ name: 'users.js', folder: 'server/routes' });
  expect(splitName('README.md')).toEqual({ name: 'README.md', folder: '' });
});

it('counts files in words', () => {
  expect([changedLine([file('a')]), changedLine([file('a'), file('b')])]).toEqual(['1 file changed', '2 files changed']);
});

describe('"Discard all"', () => {
  it('waits for Claude', () => {
    expect(discardAll([file('a')], true)).toEqual({ ids: [], title: WAIT });
  });
  it('leaves out files that cannot be discarded, and says so', () => {
    const { ids, title } = discardAll([file('a'), file('b', { stuck: 'Too large' }), file('c')], false);
    expect(ids).toEqual(['a', 'c']);
    expect(title).toContain('2 of 3 files');
  });
  it('is off when none can be, with the reason', () => {
    expect(discardAll([file('a', { stuck: 'Too large' })], false)).toEqual({ ids: [], title: 'Too large' });
    expect(discardAll([file('a', { stuck: 'x' }), file('b', { stuck: 'y' })], false).ids).toEqual([]);
  });
});

it('starts open for a short list, and then does what the user chose', () => {
  expect([isExpanded(undefined, 4), isExpanded(undefined, 5), isExpanded(true, 9), isExpanded(false, 1)]).toEqual([true, false, true, false]);
});

it('moves the focus to the next row, or to the one before after the last', () => {
  expect(neighbor(['a', 'b', 'c'], ['a', 'c'], 'b')).toBe('c');
  expect(neighbor(['a', 'b', 'c'], ['a', 'b'], 'c')).toBe('b');
  expect(neighbor(['a', 'b', 'c'], ['a'], 'b')).toBe('a');
  expect(neighbor(['a'], [], 'a')).toBeUndefined();
});

it('knows a change of Claude from a file the user kept', () => {
  expect(hasNews([file('a'), file('b')], [file('b')])).toBe(false);
  expect(hasNews([file('a')], [file('a'), file('b')])).toBe(true);
  expect(hasNews([file('a')], [file('a', { added: 5 })])).toBe(true);
});
