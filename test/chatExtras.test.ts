import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { folderOf, itemsOf, pastChats, titleOf } from '../src/chat/history';
import { mention, searchFiles } from '../src/chat/mentions';
import { chatArgs } from '../src/chat/session';
import type { ToolEnv } from '../src/chat/toolFacts';
import { isPicture, urisOf } from '../webview/flow/chatDrop';
import { ago, effortLabel, modelLabel, searchCommands, triggerAt } from '../webview/flow/chatModel';

const env: ToolEnv = { resolve: (p) => p, fileKey: (p) => p.slice(1), shortPath: (p) => p.slice(1), exists: () => true, read: () => { throw new Error('must not read files'); } };
const lines = (...m: object[]) => m.map((x) => JSON.stringify(x)).join('\n');

describe('mentions', () => {
  it('writes them as Claude Code reads them', () => {
    expect(mention('a/b.ts')).toBe('@a/b.ts');
    expect(mention('a/b.ts', { from: 3, to: 9 })).toBe('@a/b.ts#L3-9');
    expect(mention('my app/b.ts')).toBe('@"my app/b.ts"');
  });
  it('finds files, best match first', () => {
    const files = ['src/login/index.ts', 'src/old_login.ts', 'src/login.ts', 'lib/other.ts'];
    expect(searchFiles(files, 'login')).toEqual(['src/login.ts', 'src/old_login.ts', 'src/login/index.ts']);
    expect(searchFiles(files, 'lbot')).toEqual(['lib/other.ts']);
    expect(searchFiles(files, '', 2)).toHaveLength(2);
  });
});

describe('triggerAt', () => {
  it('sees commands at the start and files after a space', () => {
    expect(triggerAt('/com', 4)).toEqual({ kind: '/', query: 'com', from: 0, to: 4 });
    expect(triggerAt('see @src/lo', 11)).toEqual({ kind: '@', query: 'src/lo', from: 4, to: 11 });
    expect(triggerAt('a /b', 4)).toBeNull();
    expect(triggerAt('me@mail.com', 11)).toBeNull();
    expect(triggerAt('/compact now', 12)).toBeNull();
  });
});

describe('menus', () => {
  const opus = { value: 'opus', id: 'o-1', name: 'Opus', hint: '', efforts: ['low', 'max'], auto: true };
  const info = { models: [{ ...opus, value: 'default', name: 'Default (recommended)' }, opus, { ...opus, value: 'mini', id: 'm', name: 'Mini', efforts: [] }], commands: [] };
  const s = { busy: false, mode: 'settings' as const, model: '', effort: '', ponytail: false };
  it('names the model that is really used', () => {
    expect(modelLabel(null, s)).toBe('Choose model');
    expect(modelLabel(info, { ...s, applied: { model: 'o-1', effort: 'low' } })).toBe('Opus');
    expect(effortLabel(info, { ...s, applied: { model: 'o-1', effort: 'low' } })).toBe('Low');
    expect(effortLabel(info, { ...s, model: 'mini', effort: 'low' })).toBe('');
    expect(modelLabel(info, { ...s, model: 'mini', applied: { model: 'o-1', effort: 'low' } })).toBe('Mini');
  });
  it('ranks commands and words times', () => {
    const c = (name: string) => ({ name, hint: '', args: '' });
    expect(searchCommands([c('my-review'), c('review'), c('cost')], 're').map((x) => x.name)).toEqual(['review', 'my-review']);
    expect([ago(5000), ago(5 * 60_000), ago(3 * 3_600_000), ago(26 * 3_600_000)]).toEqual(['just now', '5 min ago', '3 h ago', 'yesterday']);
  });
  it('passes a model only when one was chosen', () => {
    expect(chatArgs({ dirs: ['/a'], mode: 'settings', model: '', effort: '' }).join(' ')).not.toMatch(/--model|--effort/);
    expect(chatArgs({ dirs: ['/a'], mode: 'auto', model: 'opus', effort: 'max' }).join(' ')).toContain('--permission-mode auto --model opus --effort max');
  });
});

describe('earlier chats', () => {
  const user = (content: unknown, more = {}) => ({ type: 'user', message: { role: 'user', content }, ...more });
  const text = lines(
    user('hidden', { isMeta: true }),
    user('<ide_opened_file>x</ide_opened_file>Add a button'),
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/app/a.ts', old_string: 'a', new_string: 'b' } }] } },
    user([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]),
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Sub' }] }, isSidechain: true },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } },
    user([{ type: 'image' }, { type: 'text', text: 'like this' }]),
  ) + '\n{"broken';
  it('shows prompts, answers and finished steps', () => {
    expect(itemsOf(text, env, 'p-')).toMatchObject([
      { kind: 'user', text: 'Add a button' },
      { kind: 'tool', tool: 'Edit', file: 'app/a.ts', status: 'done' },
      { kind: 'assistant', text: 'Done.' },
      { kind: 'user', text: 'like this', images: 1 },
    ]);
  });
  it('has a title', () => {
    const typed = { type: 'user', message: { content: '<bash-input>ls</bash-input>' } };
    const answer = { type: 'user', message: { content: '<bash-stdout>a.ts</bash-stdout><bash-stderr></bash-stderr>' } };
    expect(itemsOf(lines(typed, answer), env, 'p-')).toMatchObject([{ text: '! ls' }]);
    expect(titleOf(text)).toBe('Add a button');
    expect(titleOf(`${text}\n${lines({ type: 'ai-title', aiTitle: 'Cancel button' })}`)).toBe('Cancel button');
    expect(titleOf('{"type":"mode"}')).toBe('');
  });
  it('do not show what Claude Code noted about a stop as words of the user', () => {
    const stopped = lines(user([{ type: 'text', text: '[Request interrupted by user for tool use]' }]), user('Go on'));
    expect(itemsOf(stopped, env, 'p-')).toMatchObject([{ kind: 'user', text: 'Go on' }]);
    expect(titleOf(stopped)).toBe('Go on');
  });
  it('are listed also when they begin with a large picture', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'agent-map-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
    try {
      mkdirSync(folderOf('/app'), { recursive: true });
      const picture = { type: 'image', source: { type: 'base64', data: 'A'.repeat(300_000) } };
      writeFileSync(path.join(folderOf('/app'), '12345678-1234-1234-1234-123456789abc.jsonl'), lines(user([picture, { type: 'text', text: 'Like this' }]), { type: 'assistant', message: { content: [] }, pad: 'x'.repeat(70_000) }));
      expect((await pastChats('/app')).map((c) => c.title)).toEqual(['Like this']);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true });
    }
  });
});

describe('dropped files', () => {
  const data = (d: Record<string, string>) => ({ getData: (t: string) => d[t] ?? '' });
  it('reads what the editor puts in a drag', () => {
    expect(urisOf(data({ 'application/vnd.code.uri-list': 'file:///a/b.png\r\nfile:///a/c.ts', resourceurls: '["file:///a/b.png"]' }))).toEqual(['file:///a/b.png', 'file:///a/c.ts']);
    expect(urisOf(data({ resourceurls: 'not json', 'application/vnd.code.uri-list': 'https://x.y/z.png' }))).toEqual([]);
  });
  it('keeps only pictures from the desktop', () => {
    const drag = (...items: [string, string][]) => ({ items: items.map(([kind, type]) => ({ kind, type })) }) as any;
    expect(isPicture(drag(['file', 'image/png'], ['file', 'image/jpeg']))).toBe(true);
    expect(isPicture(drag(['file', 'image/png'], ['file', 'text/plain']))).toBe(false);
    expect(isPicture(drag(['string', 'text/uri-list']))).toBe(false);
    expect(isPicture(drag())).toBe(false);
    expect(isPicture(null)).toBe(false);
  });
});
