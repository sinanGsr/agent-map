import { describe, expect, it } from 'vitest';
import {
  detectIndent,
  hasHooks,
  HOOK_COMMAND,
  HOOK_EVENTS,
  withHooks,
  withoutHooks,
} from '../src/sources/hooks/settingsMerge';

const userHook = { type: 'command', command: 'npm run lint' };

describe('hook settings merge', () => {
  it('adds one handler per event to empty settings', () => {
    const next = withHooks({});
    expect(hasHooks(next)).toBe(true);
    const hooks = next.hooks as Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
    expect(Object.keys(hooks)).toEqual([...HOOK_EVENTS]);
    expect(hooks.PreToolUse[0]).toEqual({ matcher: 'Write', hooks: [{ type: 'command', command: HOOK_COMMAND, timeout: 5 }] });
    expect(hooks.PostToolUse[0].matcher).toBe('*');
    expect(hooks.UserPromptSubmit[0].matcher).toBeUndefined();
  });

  it('keeps existing settings and hooks untouched and does not mutate the input', () => {
    const before = { model: 'opus', hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [userHook] }] } };
    const copy = structuredClone(before);
    const next = withHooks(before);
    expect(before).toEqual(copy);
    expect(next.model).toBe('opus');
    const post = (next.hooks as any).PostToolUse;
    expect(post).toHaveLength(2);
    expect(post[0]).toEqual({ matcher: 'Edit', hooks: [userHook] });
  });

  it('is idempotent', () => {
    const once = withHooks({});
    expect(withHooks(once)).toEqual(once);
  });

  it('removes only our handlers, and cleans up what becomes empty', () => {
    const mixed = withHooks({ hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [userHook] }] } });
    expect(withoutHooks(mixed)).toEqual({ hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [userHook] }] } });
    expect(withoutHooks(withHooks({ a: 1 }))).toEqual({ a: 1 });
  });

  it('refuses to edit a hooks value with an unexpected shape', () => {
    expect(() => withHooks({ hooks: [] })).toThrow();
    expect(() => withHooks({ hooks: { Stop: 'x' } })).toThrow();
    expect(hasHooks({ hooks: 'nope' })).toBe(false);
  });

  it('detects indentation', () => {
    expect(detectIndent('{\n    "a": 1\n}')).toBe('    ');
    expect(detectIndent('{\n\t"a": 1\n}')).toBe('\t');
    expect(detectIndent('')).toBe(2);
  });
});
