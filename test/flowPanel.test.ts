import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// The panel and the service as they are, with a webview, a watcher and a thread that are only pretended.
const fake = vi.hoisted(() => ({
  posts: [] as any[], fromWebview: undefined as any, watch: {} as Record<'create' | 'change' | 'delete', any>, viewState: undefined as any, close: undefined as any,
  foldersChanged: undefined as any, panel: undefined as any, dirs: [] as string[], asked: [] as any[], errors: 0, breakScan: false,
}));

vi.mock('vscode', () => {
  const none = { dispose() {} };
  const file = (fsPath: string) => ({ fsPath, scheme: 'file' });
  return {
    EventEmitter: class {
      private on: ((x: unknown) => void)[] = [];
      event = (f: (x: unknown) => void) => (this.on.push(f), none);
      fire(x: unknown) { this.on.forEach((f) => f(x)); }
      dispose() {}
    },
    Uri: { file, joinPath: (u: any, ...p: string[]) => file([u.fsPath, ...p].join('/')) },
    RelativePattern: class {},
    ViewColumn: { Active: -1, One: 1 },
    workspace: {
      get workspaceFolders() { return fake.dirs.map((d) => ({ uri: file(d) })); },
      onDidChangeWorkspaceFolders: (f: any) => ((fake.foldersChanged = f), none),
      createFileSystemWatcher: () => ({
        ...none, onDidCreate: (f: any) => ((fake.watch.create = f), none), onDidChange: (f: any) => ((fake.watch.change = f), none), onDidDelete: (f: any) => ((fake.watch.delete = f), none),
      }),
    },
    window: {
      tabGroups: { all: [] },
      showErrorMessage: async () => void fake.errors++,
      createWebviewPanel: () => (fake.panel = {
        visible: true, reveal() {},
        webview: { asWebviewUri: (u: unknown) => u, onDidReceiveMessage: (f: any) => ((fake.fromWebview = f), none), postMessage: async (m: unknown) => void fake.posts.push(JSON.parse(JSON.stringify(m))) },
        onDidChangeViewState: (f: any) => ((fake.viewState = f), none),
        onDidDispose: (f: any) => ((fake.close = f), none),
      }),
    },
  };
});
vi.mock('node:worker_threads', async () => {
  const { ScanJobs } = await vi.importActual<typeof import('../src/flow/jobs')>('../src/flow/jobs');
  return {
    Worker: class {
      private jobs = new ScanJobs();
      private reply: any;
      on(what: string, f: any) { if (what === 'message') this.reply = f; }
      async postMessage(m: any) {
        fake.asked.push(m);
        this.reply(fake.breakScan ? { id: m.id, error: 'broken' } : await this.jobs.run({ ...m, saveTo: undefined }));
      }
      terminate() {}
    },
  };
});
vi.mock('../src/views/flowCommands', () => ({ connectWithAi: vi.fn(), linkFolder: vi.fn() }));

import { FlowPanel } from '../src/flowPanel';
import { FlowService } from '../src/flowService';

const route = (p: string) => `const app = require('express')();\napp.get('${p}', (req, res) => res.send(1));\n`;
let dir: string;
let service: FlowService;
let setsChanged: () => void;
let steps: { n: number; path: string; action: string; lines: number }[];

const count = (type: string) => fake.posts.filter((m) => m.type === type).length;
const last = (type: string) => fake.posts.filter((m) => m.type === type).at(-1);
const edit = async (rel: string, text: string, kind: 'create' | 'change' | 'delete' = 'change') => {
  const abs = path.join(dir, 'app', rel);
  if (kind === 'delete') await rm(abs);
  else await writeFile(abs, text);
  fake.watch[kind]({ fsPath: abs });
};
const scans = (n: number) => vi.waitFor(() => expect(fake.asked.length).toBeGreaterThanOrEqual(n), 8000);
/** Everything that was started has come to its end. */
const quiet = () => new Promise((r) => setTimeout(r, 60));

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'agent-map-'));
  await mkdir(path.join(dir, 'app'));
  await writeFile(path.join(dir, 'app/one.js'), route('/one'));
  Object.assign(fake, { posts: [], asked: [], errors: 0, breakScan: false, dirs: [path.join(dir, 'app')] });
  steps = [];
  const store = new Map<string, unknown>();
  const agent = {
    folder: { uri: { fsPath: path.join(dir, 'app') } }, hidden: () => [], recording: () => true, selected: () => ({ steps }),
    activity: () => ({ label: 'x', running: true, files: Object.fromEntries(steps.map((s) => [s.path, { state: 'edited' }])), latest: steps.at(-1)?.path ?? null, trail: steps }),
    onDidChangeHidden: () => ({ dispose() {} }), onDidChangeSets: (f: () => void) => ((setsChanged = f), { dispose() {} }),
  };
  const context = {
    extensionUri: { fsPath: '/ext' }, storageUri: { fsPath: path.join(dir, 'store') },
    workspaceState: { get: (k: string, d: unknown) => store.get(k) ?? d, update: async (k: string, v: unknown) => void store.set(k, v) },
  };
  service = new FlowService(context as any, agent as any);
  vi.spyOn(service, 'settled').mockResolvedValue();
  FlowPanel.show(context as any, service, { snapshot: () => [], onDidPost: () => ({ dispose() {} }), handle() {} } as any);
  fake.fromWebview({ type: 'ready' });
  await vi.waitFor(() => expect(count('graph')).toBe(1));
  await quiet();
});
afterEach(async () => {
  fake.close();
  service.dispose();
  await rm(dir, { recursive: true, force: true });
});

it('sends the graph once, and again only when it changed', async () => {
  expect(fake.asked[0].changes).toBeUndefined();
  await edit('one.js', route('/one') + '// note\n');
  await scans(2);
  await quiet();
  expect(fake.asked[1].changes).toEqual({ edited: ['app/one.js'], moved: [] });
  expect(count('graph')).toBe(1);
  await edit('two.js', route('/two'), 'create');
  await vi.waitFor(() => expect(count('graph')).toBe(2), 8000);
  expect(last('graph').graph.nodes.map((n: any) => n.label)).toEqual(['/one', '/two']);
}, 20_000);

it('gives a new webview everything, and scans fully only when asked to', async () => {
  const activity = count('activity');
  fake.panel.visible = false;
  fake.viewState();
  await edit('one.js', route('/uno')); // while hidden
  fake.panel.visible = true;
  fake.fromWebview({ type: 'ready' });
  await vi.waitFor(() => expect(last('graph').graph.nodes[0].label).toBe('/uno'));
  await quiet();
  expect(count('graph')).toBe(3); // the one it had, then the new one
  expect(count('activity')).toBeGreaterThan(activity);
  expect(fake.asked[1].changes).toEqual({ edited: ['app/one.js'], moved: [] });
  fake.fromWebview({ type: 'refresh' });
  await scans(3);
  expect(fake.asked[2].changes).toBeUndefined();
  await quiet();
  expect(count('graph')).toBe(3);
});

it('sends the graph again for new AI links and after a failure', async () => {
  await service.setAiLinks([{ from: 'a', to: 'b', why: '' }]);
  await vi.waitFor(() => expect(last('graph').aiLinks).toBe(1));
  await service.setAiLinks([]);
  await vi.waitFor(() => expect(last('graph').aiLinks).toBe(0));
  await quiet();
  const before = count('graph');
  fake.breakScan = true;
  fake.fromWebview({ type: 'refresh' });
  await vi.waitFor(() => expect(count('failed')).toBe(1));
  await quiet();
  fake.fromWebview({ type: 'refresh' });
  await vi.waitFor(() => expect(count('failed')).toBe(2));
  expect(fake.errors).toBe(1);
  await quiet();
  fake.breakScan = false;
  fake.fromWebview({ type: 'refresh' });
  await vi.waitFor(() => expect(count('graph')).toBe(before + 1)); // it clears "failed"
});

it('follows folders that are added, and sends activity only when it changed', async () => {
  await mkdir(path.join(dir, 'api'));
  await writeFile(path.join(dir, 'api/s.js'), route('/s'));
  steps = [{ n: 1, path: '../api/s.js', action: 'edit', lines: 1 }];
  setsChanged();
  await vi.waitFor(() => expect(last('activity').files).toEqual({}));
  fake.dirs.push(path.join(dir, 'api'));
  fake.foldersChanged();
  await vi.waitFor(() => expect(last('graph').graph.roots.map((r: any) => r.key)).toEqual(['app', 'api']));
  await vi.waitFor(() => expect(last('activity').files).toEqual({ 'api/s.js': 'edited' }));
  const before = count('activity');
  setsChanged();
  await new Promise((r) => setTimeout(r, 250));
  expect(count('activity')).toBe(before);
});
