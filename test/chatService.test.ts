import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatToWebview } from '../src/shared/chat';

const fake = vi.hoisted(() => ({ sessions: [] as any[], hooked: false, trusted: true, answer: 'Start Claude Code' as string | undefined, asked: [] as string[], docs: [] as any[], info: [] as string[], undo: undefined as undefined | (() => void), trashed: [] as string[], save: (_: any) => {}, touched: [] as any, spans: [] as any[], read: undefined as any }));

vi.mock('vscode', () => ({
  EventEmitter: class {
    private on: ((x: unknown) => void)[] = [];
    event = (f: (x: unknown) => void) => (this.on.push(f), { dispose() {} });
    fire(x: unknown) { this.on.forEach((f) => f(x)); }
    dispose() {}
  },
  Uri: { file: (fsPath: string) => ({ fsPath }) },
  workspace: {
    get isTrusted() { return fake.trusted; },
    get textDocuments() { return fake.docs; },
    notebookDocuments: [],
    onDidSaveTextDocument: (f: (d: unknown) => void) => ((fake.save = f), { dispose() {} }),
    fs: {
      writeFile: async (u: { fsPath: string }, b: Uint8Array) => writeFileSync(u.fsPath, b),
      delete: async (u: { fsPath: string }, o: { useTrash?: boolean }) => {
        if (!o.useTrash) throw new Error('only to the trash');
        fake.trashed.push(u.fsPath);
        rmSync(u.fsPath);
      },
    },
  },
  window: { onDidChangeActiveTextEditor: () => ({ dispose() {} }), onDidChangeTextEditorSelection: () => ({ dispose() {} }), showWarningMessage: async (_: string, o: { detail: string }) => (fake.asked.push(o.detail), fake.answer),
    showInformationMessage: (text: string) => (fake.info.push(text), new Promise((done) => (fake.undo = () => done('Undo')))) },
}));
vi.mock('../src/sources/claudeCli', async (real) => ({ ...(await real<object>()), knowsOption: async () => true }));
vi.mock('../src/sources/hooks/installHooks', () => ({ hooksIn: async () => (fake.hooked ? 'x' : undefined) }));
// Real Git is tested in commandFiles.test.ts; here the clock is a fake one.
vi.mock('../src/chat/commandFiles', () => ({ Baseline: { take: async (_: string[], read: any) => (fake.read = read, { touched: async (spans: any[]) => ((fake.spans = spans), fake.touched) }) } }));
vi.mock('../src/chat/session', () => ({
  ChatSession: class {
    said: string[] = [];
    ended: string | undefined;
    say = (id: string, text: string) => this.said.push(text) && (this.lastId = id);
    lastId = '';
    write = vi.fn();
    interrupt = vi.fn();
    setMode = vi.fn(() => 'mode-1');
    asked: { id: string; subtype: string; fields: any }[] = [];
    control = (subtype: string, fields: object) => {
      const id = `q${this.asked.length}`;
      this.asked.push({ id, subtype, fields });
      return id;
    };
    reply(subtype: string, response: object) {
      const q = this.asked.filter((a) => a.subtype === subtype).at(-1)!;
      this.feed({ type: 'control_response', response: { subtype: 'success', request_id: q.id, response } });
    }
    end = (now = false) => void (this.ended = now ? 'now' : 'idle');
    constructor(public o: any) { fake.sessions.push(this); }
    feed(...lines: object[]) { lines.forEach((l) => this.o.onLine(JSON.stringify(l))); }
  },
}));

import { ChatService, streamPause } from '../src/chat/chatService';

function setup(store = new Map<string, unknown>(), dir = '/app') {
  const events: any[] = [];
  const owned = new Set<string>();
  const roots = [{ key: 'app', dir }, { key: 'api', dir: '/api' }];
  const flow = {
    agent: { folder: { uri: { fsPath: dir } }, applyEvent: (e: unknown) => events.push(e), ownSession: (id: string, own = true) => own ? owned.add(id) : owned.delete(id), chooseSource: async () => {} },
    roots: () => roots,
    keyFor: ({ fsPath }: { fsPath: string }) => (fsPath.startsWith(`${dir}/`) ? `app${fsPath.slice(dir.length)}` : undefined),
  };
  const state = { get: (k: string, d: unknown) => store.get(k) ?? d, update: async (k: string, v: unknown) => void store.set(k, v) };
  const chat = new ChatService(state as any, flow as any);
  const posts: ChatToWebview[] = [];
  chat.onDidPost((m) => posts.push(m));
  const send = async (text: string) => {
    chat.handle({ type: 'chatSend', text });
    await vi.advanceTimersByTimeAsync(0);
  };
  const texts = () => (chat.snapshot()[0] as any).items.map((i: any) => i.text ?? i.kind);
  const status = () => (chat.snapshot()[0] as any).status;
  return { store, owned, chat, events, posts, send, texts, status, roots, flow };
}

const init = { type: 'system', subtype: 'init', session_id: 's1' };
const result = { type: 'result', subtype: 'success', result: '' };

describe('ChatService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(fake, { sessions: [], hooked: false, trusted: true, answer: 'Start Claude Code', asked: [], docs: [], info: [], undo: undefined, trashed: [], touched: [], spans: [] });
  });
  afterEach(() => void vi.useRealTimers());

  it('asks once, naming the folders, and passes the text on unchanged', async () => {
    const t = setup();
    await t.send('  make it blue ');
    await t.send('and bold');
    expect(fake.asked).toHaveLength(1);
    expect(fake.asked[0]).toContain('/app');
    expect(fake.asked[0]).toContain('/api');
    expect(fake.sessions).toHaveLength(1);
    expect(fake.sessions[0].said).toEqual(['  make it blue ', 'and bold']);
    expect(t.status().busy).toBe(true);
    expect(t.chat.snapshot()[2]).toMatchObject({ type: 'agentStep', step: { action: 'think' } });
  });

  it('starts in auto mode, says so before it starts, and keeps another choice', async () => {
    const t = setup();
    await t.send('hi');
    expect(fake.asked[0]).toContain('without asking you each time');
    expect(fake.sessions[0].o.mode).toBe('auto');
    t.chat.handle({ type: 'chatMode', mode: 'ask' });
    expect(setup(t.store).status().mode).toBe('ask');
  });

  it('shows the mode that is really on when auto is not allowed', async () => {
    const t = setup();
    await t.send('hi');
    fake.sessions[0].feed({ ...init, permissionMode: 'default' });
    expect(t.status().mode).toBe('ask');
    expect(setup(t.store).status().mode).toBe('auto'); // not the user's choice, so not kept
  });

  it('tells which session is its own', async () => {
    const t = setup();
    await t.send('hi');
    fake.sessions[0].feed(init, result);
    expect([...t.owned]).toEqual(['s1']);
  });

  it('forgets the models of another Claude Code', async () => {
    const t = setup();
    await t.send('hi');
    fake.sessions[0].reply('initialize', { models: [{ value: 'opus' }] });
    const info = (s: Map<string, unknown>) => (setup(s).chat.snapshot().find((m) => m.type === 'chatInfo') as any).info;
    expect(info(t.store)?.models).toHaveLength(1);
    t.store.set('agentMap.chat.askedClaude', '/old/claude 2.1.322');
    expect(info(t.store)).toBeNull();
  });

  it('starts nothing without consent or trust, and keeps the text', async () => {
    const t = setup();
    fake.answer = undefined;
    await t.send('secret plan');
    fake.trusted = false;
    await t.send('other plan');
    expect(fake.sessions).toHaveLength(0);
    expect(t.texts()[0]).toContain('secret plan');
    expect(t.texts()[1]).toContain('other plan');
  });

  it('feeds the change sets itself only when the hooks do not', async () => {
    const t = setup();
    await t.send('x');
    const edit = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/app/a.ts', old_string: 'a', new_string: 'b' } }] } };
    const ok = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] } };
    fake.sessions[0].feed(init, edit, ok, result);
    expect(t.events.map((e) => e.phase ?? e.kind)).toEqual(['prompt', 'pre', 'pre', 'post', 'stop']);
    expect(t.events[3]).toMatchObject({ path: 'a.ts', added: 1, removed: 1 });

    t.events.length = 0;
    fake.hooked = true; // turned on: a new process continues the conversation, and its hooks report
    await t.send('y');
    expect(fake.sessions).toHaveLength(2);
    expect(fake.sessions[1].o.resume).toBe('s1');
    fake.sessions[1].feed(init, edit, ok, result);
    expect(t.events).toEqual([]);
  });

  it('records work in an added folder too, and tells who is waiting', async () => {
    const t = setup();
    await t.send('x');
    fake.sessions[0].feed(init,
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/api/b.ts', old_string: 'a', new_string: 'b' } }] } },
      { type: 'control_request', request_id: 'r', request: { subtype: 'can_use_tool', tool_name: 'Edit', input: { file_path: '/api/b.ts' }, tool_use_id: 't1' } });
    expect(t.chat.progress()).toMatchObject({ working: true, waiting: { id: 'ask-r' } });
    t.chat.handle({ type: 'chatAnswer', id: 'ask-r', allow: true });
    fake.sessions[0].feed({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] } }, result);
    expect(t.events.find((e) => e.phase === 'post')).toMatchObject({ path: '../api/b.ts' });
    expect(t.chat.progress()).toEqual({ working: false, waiting: undefined });
  });

  it('kills a turn that does not stop, and continues the conversation afterwards', async () => {
    const t = setup();
    await t.send('x');
    fake.sessions[0].feed(init);
    t.chat.handle({ type: 'chatStop' });
    expect(fake.sessions[0].interrupt).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3100);
    expect(fake.sessions[0].ended).toBe('now');
    expect(t.status().busy).toBe(false);
    expect(t.texts().at(-1)).toContain('Stopped.');
    await t.send('y');
    expect(fake.sessions[1].o.resume).toBe('s1');
  });

  it('does not kill the next turn when the interrupt worked', async () => {
    const t = setup();
    await t.send('x');
    fake.sessions[0].feed({ type: 'command_lifecycle', command_uuid: fake.sessions[0].lastId, state: 'started' }, init);
    t.chat.handle({ type: 'chatStop' });
    fake.sessions[0].feed({ ...result, subtype: 'error_during_execution', is_error: true });
    await t.send('y');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fake.sessions).toHaveLength(1);
    expect(fake.sessions[0].ended).toBeUndefined();
    expect(t.texts().filter((x: string) => x === 'Stopped.')).toHaveLength(1);
  });

  it('ends an idle process and resumes', async () => {
    const t = setup();
    await t.send('x');
    fake.sessions[0].feed(init, result);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10);
    expect(fake.sessions[0].ended).toBe('idle');
    expect(vi.getTimerCount()).toBe(0);
    await t.send('y');
    expect(fake.sessions[1].o.resume).toBe('s1');
  });

  it('does not end the process while a background task has Claude working again', async () => {
    const t = setup();
    await t.send('hi');
    const s = fake.sessions[0];
    s.feed(init, result);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    s.feed({ type: 'stream_event', event: { type: 'message_start' } }); // nobody sent a message
    expect(t.status().busy).toBe(true);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(s.ended).toBeUndefined();
    s.feed(result);
    expect(t.status().busy).toBe(false);
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(s.ended).toBe('idle');
  });

  it('keeps the weekly limit when a report names only the other one', async () => {
    const t = setup();
    await t.send('hi');
    const at = Date.now() / 1000 + 9000;
    const report = (unifiedWindows: object) => fake.sessions[0].feed({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows } });
    report({ five_hour: { utilization: 0.1, resetsAt: at }, seven_day: { utilization: 0.9, resetsAt: at } });
    report({ five_hour: { utilization: 0.2, resetsAt: at } });
    expect((t.chat.snapshot().find((m) => m.type === 'chatUsage') as any).usage).toMatchObject({ fiveHour: { used: 20 }, week: { used: 90 } });
  });

  it('starts over with "new chat"', async () => {
    const t = setup();
    await t.send('x');
    fake.sessions[0].feed(init);
    t.chat.handle({ type: 'chatNew' });
    expect(fake.sessions[0].ended).toBe('now');
    expect(t.chat.snapshot()[0]).toMatchObject({ type: 'chat', items: [], status: { busy: false, mode: 'auto' } });
    await t.send('y');
    expect(fake.sessions[1].o.resume).toBeUndefined();
  });

  it('switches the mode live, and restarts to get back to the settings', async () => {
    const t = setup();
    await t.send('x');
    const s = fake.sessions[0];
    s.feed(init);
    t.chat.handle({ type: 'chatMode', mode: 'plan' });
    expect(s.setMode).toHaveBeenLastCalledWith('plan');
    s.feed({ type: 'control_response', response: { subtype: 'success', request_id: 'mode-1' } });
    s.feed({ type: 'system', subtype: 'status', permissionMode: 'default' }); // plan approved
    expect(t.status().mode).toBe('ask');
    t.chat.handle({ type: 'chatMode', mode: 'settings' });
    expect(s.setMode).toHaveBeenLastCalledWith('ask');
    s.feed(result);
    await t.send('y');
    expect(fake.sessions[1].o).toMatchObject({ mode: 'settings', resume: 's1' });
  });

  it('uses Ponytail from the next message on, in the same conversation, and remembers the choice', async () => {
    const t = setup();
    await t.send('x');
    fake.sessions[0].feed(init);
    expect(fake.sessions[0].o.rules).toBeUndefined();
    t.chat.handle({ type: 'chatPonytail', on: true });
    expect(t.status().ponytail).toBe(true);
    await t.send('while it works');
    expect(fake.sessions).toHaveLength(1); // the running work is not cut off
    fake.sessions[0].feed(result, result);
    await t.send('y');
    expect(fake.sessions[1].o).toMatchObject({ rules: expect.stringContaining('smallest complete change'), keepsRules: true, resume: 's1' });
    fake.sessions[1].feed(init, result);
    expect(setup(t.store).status().ponytail).toBe(true);
    t.chat.handle({ type: 'chatPonytail', on: false });
    await t.send('z');
    expect(fake.sessions[2].o.rules).toBeUndefined();
    expect(fake.sessions[2].o.resume).toBe('s1');
  });

  it('offers what Claude Code reports, and applies model and effort live', async () => {
    const t = setup();
    t.chat.handle({ type: 'chatInfo' });
    await vi.advanceTimersByTimeAsync(0);
    const s = fake.sessions[0];
    expect(s.said).toEqual([]); // no message, no tokens
    s.reply('initialize', { models: [{ value: 'opus', resolvedModel: 'o-1', displayName: 'Opus', supportsEffort: true, supportedEffortLevels: ['low', 'max'] }, { value: 'mini', displayName: 'Mini' }], commands: [{ name: 'compact', description: 'd' }] });
    s.reply('get_settings', { applied: { model: 'o-1', effort: 'low' } });
    expect(t.chat.snapshot().find((m) => m.type === 'chatInfo')).toMatchObject({ info: { models: [{ value: 'opus', efforts: ['low', 'max'] }, { value: 'mini', efforts: [] }], commands: [{ name: 'compact' }] } });
    expect(t.status()).toMatchObject({ busy: false, model: '', applied: { model: 'o-1', effort: 'low' } });

    t.chat.handle({ type: 'chatEffort', effort: 'max' });
    t.chat.handle({ type: 'chatModel', model: 'mini' });
    expect(s.asked.find((a: any) => a.subtype === 'set_model').fields).toEqual({ model: 'mini' });
    expect(t.status()).toMatchObject({ model: 'mini', effort: '' }); // it has no effort levels

    t.chat.handle({ type: 'chatModel', model: '' }); // back to the settings: a new process reads them
    await t.send('x');
    expect(fake.sessions[1].o).toMatchObject({ model: '', effort: '' });
  });

  it('learns the model quietly, but only where the user agreed before', async () => {
    const t = setup();
    t.chat.handle({ type: 'chatInfo', quiet: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.asked).toHaveLength(0);
    expect(fake.sessions).toHaveLength(0);
    await t.send('x');
    fake.sessions[0].feed(init, result);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10); // idle: ended
    t.chat.handle({ type: 'chatInfo', quiet: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.sessions).toHaveLength(2);
    expect(fake.sessions[1].said).toEqual([]);
  });

  it('starts nothing for a menu without consent', async () => {
    const t = setup();
    fake.answer = undefined;
    t.chat.handle({ type: 'chatInfo' });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.sessions).toHaveLength(0);
  });

  it('sends images, also without text', async () => {
    const t = setup();
    t.chat.handle({ type: 'chatSend', text: '', images: [{ type: 'image/png', data: 'AA' }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.sessions).toHaveLength(1);
    expect((t.chat.snapshot()[0] as any).items[0]).toMatchObject({ kind: 'user', images: 1 });
  });

  it('explains a missing Claude Code and leaves nothing running', async () => {
    const t = setup();
    await t.send('x');
    fake.sessions[0].o.onExit('spawn ENOENT', true);
    expect(t.texts().at(-1)).toContain('Install it');
    expect(t.status().busy).toBe(false);
  });

  it('sends streaming text at most every 50 ms, in order', async () => {
    const t = setup();
    await t.send('x');
    const s = fake.sessions[0];
    const ev = (event: object) => ({ type: 'stream_event', event });
    s.feed(ev({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }));
    t.posts.length = 0;
    for (let i = 0; i < 20; i++) s.feed(ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a' } }));
    expect(t.posts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60);
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0]).toMatchObject({ item: { text: 'a'.repeat(20) } });
  });

  it('sends a long text less often', () => {
    expect([0, 30_000, 1_000_000].map(streamPause)).toEqual([50, 125, 400]);
  });

  it('answers only the last of several file searches', async () => {
    const { chat, posts, flow } = setup();
    let listed = () => {};
    const ready = new Promise<void>((done) => (listed = done));
    (flow.agent as any).files = { ready: () => ready, all: () => [['src/booking.ts', 1], ['src/bar.ts', 1]] };
    const found = () => posts.filter((p) => p.type === 'chatFiles').map((p: any) => [p.query, p.files.length]);
    for (const query of ['b', 'bo', 'b', 'boo']) chat.handle({ type: 'chatFiles', query }); // typed during the first scan
    listed();
    await vi.advanceTimersByTimeAsync(1);
    expect(found()).toEqual([['boo', 1]]);
    chat.handle({ type: 'chatFiles', query: 'boo' });
    await vi.advanceTimersByTimeAsync(1);
    expect(found()).toHaveLength(2);
  });
});

describe('keep or discard', () => {
  let dir = '';
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(fake, { sessions: [], hooked: false, trusted: true, answer: 'Start Claude Code', asked: [], docs: [], info: [], undo: undefined, trashed: [], touched: [], spans: [] });
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-map-')));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);

  /** Claude changed a.ts and created b.ts; the turn is over. */
  async function worked(root = dir) {
    const t = setup(undefined, root);
    writeFileSync(path.join(dir, 'a.ts'), 'one\r\ntwo\r\n');
    chmodSync(path.join(dir, 'a.ts'), 0o755);
    await t.send('x');
    const call = (id: string, name: string, input: object) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
    const done = (id: string, tool_use_result: object) => ({ type: 'user', tool_use_result, message: { content: [{ type: 'tool_result', tool_use_id: id }] } });
    const s = fake.sessions.at(-1);
    s.feed(init, call('t1', 'Edit', { file_path: path.join(dir, 'a.ts'), old_string: 'two', new_string: '2' }));
    writeFileSync(path.join(dir, 'a.ts'), 'one\r\n2\r\n');
    s.feed(done('t1', { originalFile: null, structuredPatch: [{ oldStart: 1, newStart: 1, lines: [' one', '-two', '+2'] }] }));
    s.feed(call('t2', 'Write', { file_path: path.join(dir, 'b.ts'), content: 'b\n' }));
    writeFileSync(path.join(dir, 'b.ts'), 'b\n');
    s.feed(done('t2', { type: 'create', originalFile: null, structuredPatch: [] }), result);
    const files = () => (t.chat.snapshot().find((m) => m.type === 'chatChanges') as any).files;
    return { ...t, files, ids: () => files().map((f: any) => f.id) };
  }

  it('lists the files, also after "new chat" and in a new webview', async () => {
    const t = await worked();
    expect(t.files()).toMatchObject([
      { name: 'app/a.ts', file: 'app/a.ts', state: 'edited', added: 1, removed: 1 },
      { name: 'app/b.ts', file: 'app/b.ts', state: 'created', added: 1, removed: 0 },
    ]);
    expect(t.posts.filter((p) => p.type === 'chatChanges')).toHaveLength(2);
    t.chat.handle({ type: 'chatNew' });
    expect(t.files()).toHaveLength(2);
    t.chat.handle({ type: 'chatChangeKeep', ids: t.ids() });
    expect(t.files()).toEqual([]);
    expect(readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe('one\r\n2\r\n');
  });

  it('shows the first change of a command that still runs', async () => {
    const t = setup(undefined, dir);
    const a = path.join(dir, 'a.ts');
    await t.send('x');
    fake.sessions.at(-1).feed(init, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'long' } }] } });
    await vi.advanceTimersByTimeAsync(400);
    writeFileSync(a, 'new\n');
    fake.touched = [{ abs: a, before: { kind: 'missing' }, at: Date.now() }];
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.posts.some((p) => p.type === 'agentStep' && p.step.action === 'create')).toBe(true);
    expect(t.status().busy).toBe(true);
  });

  it('is at work until the agents are done, and waits only a moment for Claude to go on', async () => {
    const t = setup(undefined, dir);
    await t.send('x');
    const s = fake.sessions.at(-1);
    s.feed(init, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'A', name: 'Agent', input: { description: 'one' } }] } },
      { type: 'system', subtype: 'task_started', task_id: 'k1', tool_use_id: 'A', task_type: 'local_agent', description: 'one' },
      { type: 'user', tool_use_result: { isAsync: true }, message: { content: [{ type: 'tool_result', tool_use_id: 'A' }] } }, result);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.status().busy).toBe(true);
    expect(t.chat.snapshot()[1]).toMatchObject({ type: 'chatAgents', agents: [{ name: 'one', status: 'running' }] });
    s.feed({ type: 'system', subtype: 'task_notification', task_id: 'k1', status: 'completed' });
    expect(t.status().busy).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(t.status().busy).toBe(false);
    expect(t.posts.filter((p) => p.type === 'agentStep' && p.step.action === 'done')).toHaveLength(1);
  });

  it('puts the files back as they were, and undoes that', async () => {
    const t = await worked();
    t.chat.handle({ type: 'chatChangeDiscard', ids: t.ids() });
    await settle();
    expect(readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe('one\r\ntwo\r\n');
    expect(statSync(path.join(dir, 'a.ts')).mode & 0o777).toBe(0o755);
    expect(fake.trashed).toEqual([path.join(dir, 'b.ts')]);
    expect(fake.info).toEqual(['Discarded the changes in 2 files']);
    expect(t.files()).toEqual([]);
    fake.undo!();
    await settle();
    expect(readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe('one\r\n2\r\n');
    expect(existsSync(path.join(dir, 'b.ts'))).toBe(true);
    expect(t.files()).toHaveLength(2);
  });

  it('lists what a command changed, and leaves out what the user saved', async () => {
    const t = setup(undefined, dir);
    const a = path.join(dir, 'a.ts');
    const mine = path.join(dir, 'mine.ts');
    await t.send('x');
    const s = fake.sessions.at(-1);
    s.feed(init, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'sed' } }] } });
    writeFileSync(a, 'new\n');
    writeFileSync(mine, 'mine\n');
    const old = { kind: 'text', text: 'old\n', bytes: new TextEncoder().encode('old\n') };
    fake.touched = [{ abs: a, before: old, at: Date.now() }, { abs: mine, before: old, at: Date.now() }];
    fake.save({ uri: { scheme: 'file', fsPath: mine } });
    s.feed({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] } });
    await vi.advanceTimersByTimeAsync(400);
    const files = () => (t.chat.snapshot().find((m) => m.type === 'chatChanges') as any).files;
    expect(files()).toMatchObject([{ name: 'app/a.ts', state: 'edited', added: 1, removed: 1 }]); // while Claude still works
    expect(fake.spans[0].to).toBeLessThan(Infinity);
    const steps = t.posts.flatMap((p) => (p.type === 'agentStep' && p.step.id.startsWith('cmd-') ? [p.step] : []));
    expect(steps).toMatchObject([{ phase: 'start', action: 'edit', file: 'app/a.ts', before: 'old', after: 'new', line: 1 }, { phase: 'end', added: 1, removed: 1 }]);
    s.feed(result);
    await settle();
    t.chat.handle({ type: 'chatChangeDiscard', ids: files().map((f: any) => f.id) });
    await settle();
    expect(readFileSync(a, 'utf8')).toBe('old\n');
    expect(readFileSync(mine, 'utf8')).toBe('mine\n');
    fake.touched = 1234;
    await t.send('y');
    s.feed({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: {} }] } }, result);
    await settle();
    expect(t.texts().join()).toContain('1,234 files');
  });

  it('brings a deleted script back so that it can still be run', async () => {
    const t = setup(undefined, dir);
    const a = path.join(dir, 'a.ts');
    writeFileSync(a, 'echo hi\n');
    chmodSync(a, 0o755);
    await t.send('x');
    const s = fake.sessions.at(-1);
    s.feed(init, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'rm' } }] } });
    const before = fake.read(a);
    rmSync(a);
    fake.touched = [{ abs: a, before }];
    s.feed({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] } }, result);
    await settle();
    t.chat.handle({ type: 'chatChangeDiscard', ids: (t.chat.snapshot().find((m) => m.type === 'chatChanges') as any).files.map((f: any) => f.id) });
    await settle();
    expect(readFileSync(a, 'utf8')).toBe(new TextDecoder().decode(before.bytes));
    expect(statSync(a).mode & 0o111).toBe(0o111);
  });

  it('needs "Discard anyway" for later edits, and saved documents', async () => {
    const t = await worked();
    writeFileSync(path.join(dir, 'a.ts'), 'mine');
    fake.answer = undefined;
    t.chat.handle({ type: 'chatChangeDiscard', ids: t.ids() });
    await settle();
    expect(readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe('mine');
    expect(fake.trashed).toEqual([]);
    fake.answer = 'Discard anyway';
    fake.docs = [{ isDirty: true, uri: { scheme: 'file', fsPath: path.join(dir, 'a.ts') } }];
    t.chat.handle({ type: 'chatChangeDiscard', ids: [t.ids()[0]] });
    await settle();
    expect(t.texts().at(-1)).toContain('Save or undo your own changes first');
    fake.docs = [];
    t.chat.handle({ type: 'chatChangeDiscard', ids: [t.ids()[0]] });
    await settle();
    expect(readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe('one\r\ntwo\r\n');
    expect(fake.info).toEqual(['Discarded the changes in app/a.ts']);
  });

  it('refuses while Claude works', async () => {
    const t = await worked();
    await t.send('more');
    t.chat.handle({ type: 'chatChangeDiscard', ids: t.ids() });
    await settle();
    expect(t.texts().at(-1)).toContain('still working');
    expect(t.files()).toHaveLength(2);
  });

  it('works in a project that was opened through a symbolic link', async () => {
    const link = `${dir}-link`;
    symlinkSync(dir, link);
    try {
      const t = await worked(link);
      expect(t.files().map((f: any) => f.name)).toEqual(['app/a.ts', 'app/b.ts']);
      t.chat.handle({ type: 'chatChangeDiscard', ids: t.ids() });
      await settle();
      expect(readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe('one\r\ntwo\r\n');
    } finally {
      unlinkSync(link);
    }
  });
});
