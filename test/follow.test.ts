// What Claude did, from the files it writes to the change sets: AgentService and its two followers, with real files.
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ info: [] as string[], app: '', watchers: [] as { base: string; create?: any; change?: any; delete?: any }[] }));
vi.mock('vscode', async () => {
  const fs = await import('node:fs/promises');
  const none = { dispose() {} };
  return {
    EventEmitter: class {
      private on: (() => void)[] = [];
      event = (f: () => void) => (this.on.push(f), none);
      fire() { this.on.forEach((f) => f()); }
      dispose() {}
    },
    Uri: { file: (fsPath: string) => ({ fsPath, scheme: 'file' }), joinPath: (u: any, ...p: string[]) => ({ fsPath: [u.fsPath, ...p].join('/'), scheme: 'file' }) },
    RelativePattern: class { constructor(readonly base: any, readonly pattern: string) {} },
    window: { showInformationMessage: async (m: string) => void fake.info.push(m) },
    workspace: {
      get workspaceFolders() { return [{ uri: { fsPath: fake.app }, name: 'app' }]; },
      fs: { readFile: (u: any) => fs.readFile(u.fsPath) },
      getConfiguration: () => ({ get: (_: string, d: unknown) => d }),
      onDidChangeConfiguration: () => none,
      onDidSaveTextDocument: () => none,
      createFileSystemWatcher: (p: any) => {
        const w: (typeof fake.watchers)[0] = { base: p.pattern };
        fake.watchers.push(w);
        return { ...none, onDidCreate: (f: any) => ((w.create = f), none), onDidChange: (f: any) => ((w.change = f), none), onDidDelete: (f: any) => ((w.delete = f), none) };
      },
    },
  };
});

import { AgentService } from '../src/agentService';
import { folderOf } from '../src/chat/history';
import { STALE_MS } from '../src/model/changeSets';
import { removeHooks } from '../src/sources/hooks/installHooks';
import { withHooks } from '../src/sources/hooks/settingsMerge';

let dir = '';
let app = '';
let service: AgentService;
const T = Date.now() - 60_000;
const line = (n: number, type: string, message: object, more: object = {}) => `${JSON.stringify({ type, timestamp: new Date(T + n * 1000).toISOString(), cwd: app, message, ...more })}\n`;
const prompt = (n: number, content: string) => line(n, 'user', { content });
const session = (name: string) => path.join(folderOf(app), `${name}.jsonl`);
const poke = (pattern: string, file: string) => fake.watchers.find((w) => w.base === pattern)!.change({ fsPath: file, scheme: 'file' });
const labels = () => service.store.sets.map((s) => s.label);
const start = () => (service = new AgentService({ uri: { fsPath: app, scheme: 'file' }, name: 'app', index: 0 } as any, { get: (_: string, d: unknown) => d } as any));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-map-')));
  app = path.join(dir, 'app');
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(dir, 'claude'));
  mkdirSync(path.join(app, '.claude'), { recursive: true });
  mkdirSync(folderOf(app), { recursive: true });
  Object.assign(fake, { watchers: [], info: [], app });
});
afterEach(() => {
  service?.dispose();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('shows the other sessions when one cannot be read', async () => {
  writeFileSync(session('good'), prompt(0, 'Good'));
  mkdirSync(session('bad')); // open() works, read() does not
  start();
  await vi.waitFor(() => expect(labels()).toEqual(['Good']));
  appendFileSync(session('good'), prompt(1, 'More'));
  poke('*.jsonl', session('bad'));
  poke('*.jsonl', session('good'));
  await vi.waitFor(() => expect(labels()).toEqual(['Good', 'More']));
});

it('does not repeat prompts when Claude Code takes back the end of a session file', async () => {
  const first = prompt(0, 'One');
  writeFileSync(session('s'), first + prompt(1, 'Two'));
  start();
  await vi.waitFor(() => expect(labels()).toEqual(['One', 'Two']));
  truncateSync(session('s'), Buffer.byteLength(first));
  poke('*.jsonl', session('s'));
  await wait(300);
  appendFileSync(session('s'), prompt(2, 'Three'));
  poke('*.jsonl', session('s'));
  await vi.waitFor(() => expect(labels()).toContain('Three'));
  expect(labels()).toEqual(['One', 'Two', 'Three']);
});

it('reads the first line of a log that did not exist when recording with hooks began', async () => {
  start();
  await service.chooseSource();
  writeFileSync(path.join(app, '.claude/settings.json'), JSON.stringify(withHooks({})));
  await service.chooseSource();
  await wait(50);
  const log = path.join(app, '.claude/agent-map/events.jsonl');
  mkdirSync(path.dirname(log));
  writeFileSync(log, `${JSON.stringify({ v: 1, t: Date.now(), ev: 'UserPromptSubmit', s: 'S', prompt: 'First with hooks' })}\n`);
  poke('.claude/agent-map/events.jsonl', log);
  await vi.waitFor(() => expect(labels()).toEqual(['First with hooks']));
});

it('tells the views when a silent session counts as finished, also if another prompt is shown', async () => {
  start();
  await service.chooseSource();
  vi.useFakeTimers();
  const at = Date.now();
  service.applyEvent({ kind: 'prompt', ts: at, session: 'A', prompt: 'old' });
  service.applyEvent({ kind: 'stop', ts: at + 1, session: 'A' });
  service.applyEvent({ kind: 'prompt', ts: at + 2, session: 'B', prompt: 'new' });
  service.select(service.store.sets[0].id);
  let told = 0;
  service.onDidChangeSets(() => told++);
  vi.advanceTimersByTime(STALE_MS + 5000);
  expect(service.store.running(Date.now())).toBeUndefined();
  expect(told).toBe(1);
});

it('says so when there are no hooks to remove', async () => {
  await removeHooks({} as any);
  expect(fake.info).toEqual(['Agent Map: no recording hooks are installed in app.']);
});
