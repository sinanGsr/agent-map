// Runs the real hook script the way Claude Code does: JSON on stdin, nothing expected on stdout.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseEventLine } from '../src/model/events';

const dir = mkdtempSync(join(tmpdir(), 'agent-map-hook-'));
const script = join(dir, 'hook.cjs');
copyFileSync(join(__dirname, '..', 'resources', 'hook.cjs'), script);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(input: unknown): { stdout: string; ms: number } {
  const start = performance.now();
  const stdout = execFileSync(process.execPath, [script], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
  }).toString();
  return { stdout, ms: performance.now() - start };
}

function lines(): any[] {
  return readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
}

describe('hook.cjs', () => {
  it('appends compact lines, never prints, and stays fast', () => {
    const existing = join(dir, 'existing.ts');
    writeFileSync(existing, 'x');
    const base = { session_id: 'S1', cwd: dir, transcript_path: '/t.jsonl' };

    const r = run({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'Add booking cancellation' });
    expect(r.stdout).toBe('');
    run({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_use_id: 'w1', tool_input: { file_path: 'new.ts', content: 'a\nb' } });
    run({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_use_id: 'w2', tool_input: { file_path: existing, content: 'a' } });
    run({
      ...base,
      hook_event_name: 'PostToolUse',
      tool_name: 'Read',
      tool_input: { file_path: existing },
      tool_response: { file: { content: 'x'.repeat(100_000) } }, // must not end up in the log
    });
    run({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: existing, old_string: 'a', new_string: 'b\nc\nd' } });
    run({ ...base, hook_event_name: 'Stop', stop_hook_active: false });

    const out = lines();
    expect(out.map((l) => l.ev)).toEqual(['UserPromptSubmit', 'PreToolUse', 'PreToolUse', 'PostToolUse', 'PostToolUse', 'Stop']);
    expect(out[0]).toMatchObject({ prompt: 'Add booking cancellation', s: 'S1', transcript: '/t.jsonl' });
    expect(out[1]).toMatchObject({ tool: 'Write', file: join(dir, 'new.ts'), existed: false, id: 'w1' });
    expect(out[2]).toMatchObject({ existed: true });
    expect(out[4]).toMatchObject({ tool: 'Edit', add: 3, del: 1 });
    for (const l of readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n')) expect(l.length).toBeLessThan(4096);

    // Round trip through the extension's parser.
    expect(parseEventLine(JSON.stringify(out[4]), dir)).toMatchObject({ kind: 'tool', path: 'existing.ts', added: 3 });

    // Node start-up dominates. Generous bound so slow CI machines don't flake; prints the real number.
    console.log(`hook run time: ${r.ms.toFixed(0)} ms`);
    expect(r.ms).toBeLessThan(1000);
  });

  it('exits 0 silently on garbage input', () => {
    expect(run('not json').stdout).toBe('');
    expect(run('').stdout).toBe('');
  });
});
