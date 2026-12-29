import { describe, expect, it } from 'vitest';
import { parseEventLine, splitLines, toWorkspaceRelative, toProjectRelative } from '../src/model/events';
import { isExcluded } from '../src/model/exclude';

const ROOT = '/work/app';

describe('parseEventLine', () => {
  it('parses a prompt', () => {
    const e = parseEventLine(
      JSON.stringify({ v: 1, t: 10, ev: 'UserPromptSubmit', s: 'S1', prompt: 'Add booking cancellation' }),
      ROOT,
    );
    expect(e).toEqual({ kind: 'prompt', ts: 10, session: 'S1', prompt: 'Add booking cancellation', transcript: undefined });
  });

  it('parses a tool event and makes the path workspace-relative', () => {
    const e = parseEventLine(
      JSON.stringify({ v: 1, t: 11, ev: 'PostToolUse', s: 'S1', tool: 'Edit', id: 'tu1', file: '/work/app/lib/boat.dart', add: 3, del: 1 }),
      ROOT,
    );
    expect(e).toMatchObject({ kind: 'tool', phase: 'post', tool: 'Edit', id: 'tu1', path: 'lib/boat.dart', added: 3, removed: 1 });
  });

  it('drops the path for files outside the workspace', () => {
    const e = parseEventLine(
      JSON.stringify({ v: 1, t: 1, ev: 'PreToolUse', s: 'S', tool: 'Read', file: '/home/me/.claude/x.md' }),
      ROOT,
    );
    expect(e).toMatchObject({ kind: 'tool', path: undefined });
  });

  it('ignores blank, broken and unknown lines', () => {
    expect(parseEventLine('', ROOT)).toBeNull();
    expect(parseEventLine('{"v":1,"t":1,"ev":"PostTool', ROOT)).toBeNull();
    expect(parseEventLine('{"v":1,"t":1,"ev":"Notification"}', ROOT)).toBeNull();
    expect(parseEventLine('[1,2]', ROOT)).toBeNull();
    expect(parseEventLine('{"v":1,"ev":"Stop"}', ROOT)).toBeNull(); // no timestamp
  });

  it('treats negative or bogus line counts as zero', () => {
    const e = parseEventLine('{"v":1,"t":1,"ev":"PostToolUse","tool":"Edit","add":-4,"del":"x"}', ROOT);
    expect(e).toMatchObject({ added: 0, removed: 0, session: '' });
  });
});

describe('toWorkspaceRelative', () => {
  it('handles prefixes that are not folder boundaries', () => {
    expect(toWorkspaceRelative('/work/app2/x.ts', ROOT)).toBeUndefined();
    expect(toWorkspaceRelative('/work/app', ROOT)).toBeUndefined();
    expect(toWorkspaceRelative('/work/app/x.ts', ROOT + '/')).toBe('x.ts');
  });

  it('handles Windows paths and drive-letter case', () => {
    expect(toWorkspaceRelative('c:\\Work\\App\\lib\\a.dart', 'C:\\Work\\App')).toBe('lib/a.dart');
  });
});

describe('splitLines', () => {
  it('keeps an unfinished last line for the next read', () => {
    const a = splitLines('', '{"a":1}\n{"b"');
    expect(a).toEqual({ lines: ['{"a":1}'], rest: '{"b"' });
    const b = splitLines(a.rest, ':2}\n');
    expect(b).toEqual({ lines: ['{"b":2}'], rest: '' });
  });
});

describe('isExcluded', () => {
  it('excludes dependency folders, lock files and our own log', () => {
    expect(isExcluded('node_modules/x/index.js')).toBe(true);
    expect(isExcluded('packages/a/node_modules/x.js')).toBe(true);
    expect(isExcluded('yarn.lock')).toBe(true);
    expect(isExcluded('pages/login.tsx.tmp.9384.131831fa4c6f')).toBe(true);
    expect(isExcluded('pages/notes.tmp.tsx')).toBe(false);
    expect(isExcluded('.claude/agent-map/events.jsonl')).toBe(true);
    expect(isExcluded('.claude/settings.json')).toBe(false);
    expect(isExcluded('lib/build_helpers.dart')).toBe(false);
  });
});

describe('hidden paths', async () => {
  const { addHidden, isHidden } = await import('../src/model/hidden');
  it('hides a folder and everything inside it, but not look-alike names', () => {
    expect(isHidden('ios/Runner/AppDelegate.swift', ['ios'])).toBe(true);
    expect(isHidden('ios', ['ios'])).toBe(true);
    expect(isHidden('iosHelpers/a.dart', ['ios'])).toBe(false);
  });
  it('keeps the list minimal', () => {
    expect(addHidden(['ios/Runner', 'android'], 'ios')).toEqual(['android', 'ios']);
    expect(addHidden(['ios'], 'ios/Runner')).toEqual(['ios']);
    expect(addHidden([], '/web/')).toEqual(['web']);
  });
});

describe('toProjectRelative', () => {
  it('names files of the other folders from the first one', () => {
    const rel = (abs: string, root = '/w/app', others = ['/w/app', '/w/api', '/x/lib']) => toProjectRelative(abs, root, others);
    expect(rel('/w/app/a.ts')).toBe('a.ts');
    expect(rel('/w/api/src/b.ts')).toBe('../api/src/b.ts');
    expect(rel('/x/lib/c.ts')).toBe('../../x/lib/c.ts');
    expect(rel('/w/apiary/d.ts')).toBeUndefined();
    expect(rel('/home/.claude/x')).toBeUndefined();
    expect(rel('C:\\api\\b.ts', 'C:\\app', ['c:\\api'])).toBe('../api/b.ts');
    expect(rel('D:\\api\\b.ts', 'C:\\app', ['D:\\api'])).toBeUndefined();
  });
});
