import { describe, expect, it } from 'vitest';
import { Protocol, type ProtocolEvent } from '../src/chat/protocol';
import { chatArgs } from '../src/chat/session';
import type { ToolEnv } from '../src/chat/toolFacts';

function setup(files: Record<string, string> = {}) {
  const env: ToolEnv = {
    resolve: (p) => (p.startsWith('/') ? p : `/ws/${p}`),
    fileKey: (abs) => (abs.startsWith('/ws/') ? `ws/${abs.slice(4)}` : undefined),
    shortPath: (abs) => abs.replace('/ws/', ''),
    exists: (abs) => abs in files,
    read: (abs) => files[abs],
  };
  const p = new Protocol(env);
  const feed = (...lines: object[]) => lines.flatMap((l) => p.line(JSON.stringify(l)));
  return { p, feed, files };
}

const steps = (evs: ProtocolEvent[]) => evs.flatMap((e) => (e.type === 'step' ? [e.step] : []));
const items = (evs: ProtocolEvent[]) => evs.flatMap((e) => (e.type === 'item' ? [e.item] : []));

const stream = (event: object, parent: string | null = null) => ({ type: 'stream_event', event, parent_tool_use_id: parent });
const call = (id: string, name: string, input: object, parent: string | null = null) => ({
  type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] },
});
const done = (id: string, details: unknown = {}, extra: object = {}) => ({
  type: 'user', tool_use_result: details, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...extra }] },
});
const ask = (request_id: string, tool_name: string, input: object, tool_use_id = 't1') => ({
  type: 'control_request', request_id, request: { subtype: 'can_use_tool', tool_name, input, tool_use_id },
});
const life = (command_uuid: string, state: string) => ({ type: 'command_lifecycle', command_uuid, state });
const result = (extra: object = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: '', ...extra });

describe('chat protocol', () => {
  it('ignores broken and unknown lines', () => {
    const { p } = setup();
    for (const l of ['', '{', 'null', '[]', '{"type":"new"}', '{"type":"assistant"}', '{"type":"user","message":{"content":"x"}}', '{"type":"stream_event"}', '{"type":"control_request"}']) {
      expect(p.line(l)).toEqual([]);
    }
  });

  it('streams a text under one id and finishes it with the complete message', () => {
    const { p, feed } = setup();
    p.sent('u1', 'hi');
    const evs = feed(
      stream({ type: 'message_start' }),
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } }),
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Hello' }] } },
      stream({ type: 'content_block_stop', index: 0 }),
      result({ result: 'Hello' }),
    );
    const texts = items(evs);
    expect(new Set(texts.map((t) => t.id)).size).toBe(1);
    expect(texts.map((t) => ('text' in t ? t.text : ''))).toEqual(['Hel', 'Hello', 'Hello']);
    expect(texts.at(-1)).toMatchObject({ streaming: false });
    expect(steps(evs).map((s) => s.action)).toEqual(['done']); // 'think' was already given when it was sent
    expect(p.busy).toBe(false);
  });

  it('starts an edit as soon as the path is known, then adds the change once', () => {
    const { p, feed } = setup({ '/ws/a.ts': 'one\ntwo\nthree\n' });
    p.sent('u1', 'x');
    const input = { replace_all: false, file_path: '/ws/a.ts', old_string: 'two', new_string: '2' };
    const early = feed(
      stream({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't1', name: 'Edit', input: {} } }),
      stream({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"replace_all":false,"file_path":"/ws/' } }),
      stream({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'a.ts"' } }),
      stream({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: ',"old_string":"two' } }),
    );
    expect(steps(early)).toEqual([{ id: 't1', phase: 'start', action: 'edit', file: 'ws/a.ts' }]);
    const full = feed(call('t1', 'Edit', input), call('t1', 'Edit', input));
    expect(steps(full)).toEqual([{ id: 't1', phase: 'start', action: 'edit', file: 'ws/a.ts', before: 'two', after: '2', line: 2 }]);
    const end = feed(done('t1', { structuredPatch: [{ oldStart: 1, newStart: 1, lines: [' one', '-two', '+2', ' three'] }] }));
    expect(steps(end)[0]).toEqual({ id: 't1', phase: 'end', action: 'edit', file: 'ws/a.ts', line: 2, added: 1, removed: 1, ok: true });
    expect(steps(end)[1].action).toBe('think');
    expect(items(end)[0]).toMatchObject({ status: 'done', added: 1, removed: 1, detail: 'a.ts' });
  });

  it('says when a tool is about to run, and passes on a result only when it is clear whose it is', () => {
    const { p, feed } = setup();
    p.sent('u1', 'x');
    const input = { file_path: '/ws/a.ts', old_string: 'a', new_string: 'b' };
    feed(
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'Edit' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":"/ws/a.ts"' } }),
    );
    expect(feed(call('t1', 'Edit', input))[0]).toEqual({ type: 'toolReady', id: 't1' });
    feed(ask('r1', 'Edit', input));
    expect(p.answer('ask-r1', true).slice(0, 2).map((e) => e.type)).toEqual(['toolReady', 'reply']);
    feed(call('t2', 'Edit', input));
    const both = feed({ type: 'user', tool_use_result: { x: 1 }, message: { content: [{ type: 'tool_result', tool_use_id: 't1' }, { type: 'tool_result', tool_use_id: 't2' }] } });
    const ends = (evs: ProtocolEvent[]) => evs.flatMap((e) => (e.type === 'toolEnd' ? [e] : []));
    expect(ends(both).map((e) => e.result)).toEqual([undefined, undefined]);
    feed(call('t3', 'Edit', input));
    expect(ends(feed(done('t3', { x: 1 })))[0]).toMatchObject({ ok: true, input, result: { x: 1 } });
  });

  it('does not repeat the start of a read', () => {
    const { p, feed } = setup();
    p.sent('u1', 'x');
    const evs = feed(
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'Read' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":"/ws/a.ts"}' } }),
      call('t1', 'Read', { file_path: '/ws/a.ts' }),
    );
    expect(steps(evs)).toHaveLength(1);
  });

  it('tells a new file from an overwritten one, even when the file is written before we look', () => {
    const { p, feed } = setup({ '/ws/old.ts': 'x', '/ws/new.ts': 'a' });
    p.sent('u1', 'x');
    expect(steps(feed(call('t1', 'Write', { file_path: '/ws/fresh.ts', content: 'a' })))[0].action).toBe('create');
    expect(steps(feed(call('t2', 'Write', { file_path: '/ws/old.ts', content: 'a' })))[0].action).toBe('edit');
    feed(call('t3', 'Write', { file_path: '/ws/new.ts', content: 'a\nb\n' }));
    const end = feed(done('t3', { type: 'create', structuredPatch: [] }));
    expect(steps(end)[0]).toMatchObject({ action: 'create', added: 2 });
    expect(end.find((e) => e.type === 'toolEnd')).toMatchObject({ existed: false });
  });

  it('gives files outside the map no key', () => {
    const { p, feed } = setup();
    p.sent('u1', 'x');
    const evs = feed(call('t1', 'Read', { file_path: '/etc/hosts' }));
    expect(steps(evs)[0]).not.toHaveProperty('file');
    expect(items(evs)[0]).toMatchObject({ detail: '/etc/hosts' });
  });

  it('shows the files of a subagent on the cursor, but nothing of it in the chat', () => {
    const { p, feed } = setup();
    p.sent('u1', 'x');
    feed(call('agent', 'Agent', { description: 'look' }));
    const evs = feed(
      { type: 'assistant', parent_tool_use_id: 'agent', message: { content: [{ type: 'text', text: 'secret' }] } },
      call('t1', 'Read', { file_path: '/ws/a.ts' }, 'agent'),
      done('t1'),
    );
    expect(items(evs)).toEqual([]);
    expect(steps(evs).map((s) => [s.phase, s.file])).toEqual([['start', 'ws/a.ts'], ['end', 'ws/a.ts']]);
  });

  it('asks for permission and passes the answer on unchanged', () => {
    const { p, feed } = setup();
    p.sent('u1', 'x');
    const evs = feed(ask('r1', 'Bash', { command: 'rm x' }));
    expect(items(evs)[0]).toMatchObject({ id: 'ask-r1', status: 'waiting', command: 'rm x' });
    expect(p.currentStep()?.action).toBe('wait');
    const yes = p.answer('ask-r1', true);
    expect(yes[0]).toMatchObject({ message: { response: { request_id: 'r1', response: { behavior: 'allow', updatedInput: { command: 'rm x' } } } } });
    expect(items(yes)[0]).toMatchObject({ status: 'allowed' });
    expect(p.answer('ask-r1', true)).toEqual([]); // a second click
  });

  it('marks a denied tool as denied', () => {
    const { p, feed } = setup();
    p.sent('u1', 'x');
    feed(call('t1', 'Bash', { command: 'rm x' }), ask('r1', 'Bash', { command: 'rm x' }));
    expect(p.answer('ask-r1', false)[0]).toMatchObject({ message: { response: { response: { behavior: 'deny' } } } });
    expect(items(feed(done('t1', null, { is_error: true })))[0]).toMatchObject({ status: 'failed', error: 'Denied' });
  });

  it('answers questions through the input', () => {
    const { p, feed } = setup();
    p.sent('u1', 'x');
    const input = { questions: [{ question: 'Color?', options: [{ label: 'Red' }, { label: 'Blue' }] }] };
    expect(items(feed(call('t1', 'AskUserQuestion', input)))).toEqual([]);
    expect(items(feed(ask('r1', 'AskUserQuestion', input)))[0]).toMatchObject({ questions: [{ question: 'Color?' }] });
    expect(p.answer('ask-r1', true, { 'Color?': 'Blue' }).find((e) => e.type === 'reply')).toMatchObject({
      message: { response: { response: { updatedInput: { ...input, answers: { 'Color?': 'Blue' } } } } },
    });
  });

  it('shows everything a tool it does not know would get', () => {
    const { feed } = setup();
    const item = items(feed(ask('r1', 'mcp__db__drop', { table: 'users', force: true })))[0];
    expect('command' in item && item.command).toContain('"force": true');
  });

  it('refuses control requests it cannot answer, instead of leaving Claude waiting', () => {
    const { feed } = setup();
    expect(feed({ type: 'control_request', request_id: 'r1', request: { subtype: 'other' } })[0]).toMatchObject({
      type: 'reply', message: { response: { subtype: 'error', request_id: 'r1' } },
    });
  });

  it('closes everything open when it is cancelled, interrupted or gone', () => {
    const { p, feed } = setup();
    p.sent('u1', 'x');
    feed(call('t1', 'Bash', { command: 'sleep' }), ask('r1', 'Bash', { command: 'sleep' }));
    expect(items(feed({ type: 'control_cancel_request', request_id: 'r1' }))[0]).toMatchObject({ status: 'denied' });
    feed(ask('r2', 'Bash', { command: 'sleep' }));
    const evs = p.close();
    expect(items(evs).map((i) => 'status' in i && i.status)).toEqual(['denied', 'failed']);
    expect(steps(evs).at(-1)?.action).toBe('done');
    expect(p.busy).toBe(false);
    expect(p.close()).toEqual([]);
  });

  it('stays busy until the turn of a queued message is over', () => {
    const { p, feed } = setup();
    p.sent('u1', 'one');
    feed(life('u1', 'queued'), life('u1', 'started'));
    p.sent('u2', 'two');
    feed(life('u2', 'queued'));
    expect(steps(feed(result())).some((s) => s.action === 'done')).toBe(false);
    expect(p.busy).toBe(true);
    const next = feed(life('u1', 'completed'), life('u2', 'started'));
    expect(next[0]).toEqual({ type: 'turnStart', prompt: 'two' });
    feed(result());
    expect(p.busy).toBe(false);
  });

  it('is done when the only message is taken back before Claude read it', () => {
    const { p, feed } = setup();
    p.sent('u1', 'one');
    feed(life('u1', 'queued'), life('u1', 'cancelled'));
    expect(p.busy).toBe(false);
  });

  it('counts a message that was taken into the running turn as answered', () => {
    const { p, feed } = setup();
    p.sent('u1', 'one');
    feed(life('u1', 'queued'), life('u1', 'started'));
    p.sent('u2', 'two');
    expect(feed(life('u2', 'queued'), life('u2', 'started'))).toEqual([]);
    feed(result());
    expect(p.busy).toBe(false);
  });

  it('is done at the first result when Claude Code does not report on messages', () => {
    const { p, feed } = setup();
    p.sent('u1', 'one');
    p.sent('u2', 'two');
    feed(result());
    expect(p.busy).toBe(false);
    feed(stream({ type: 'message_start' })); // it did run the second one
    expect(p.busy).toBe(true);
  });

  it('reports errors once, and not at all after Stop', () => {
    const { p, feed } = setup();
    p.sent('u1', 'x');
    const limit = { type: 'assistant', message: { content: [{ type: 'text', text: 'Limit reached' }] } };
    expect(items(feed(limit, result({ is_error: true, result: 'Limit reached' })))).toHaveLength(1);
    p.sent('u2', 'x');
    expect(items(feed(result({ subtype: 'error_max_turns' })))[0]).toMatchObject({ kind: 'notice', level: 'error' });
    p.sent('u3', 'x');
    p.stopping = true;
    expect(items(feed(result({ subtype: 'error_during_execution', is_error: true })))).toEqual([]);
    expect(p.stopping).toBe(false);
  });
});

describe('chatArgs', () => {
  it('passes no mode, model or prompt of our own', () => {
    const args = chatArgs({ dirs: ['/a', '/b'], mode: 'settings' });
    expect(args).not.toContain('--permission-mode');
    expect(args.join(' ')).not.toMatch(/system-prompt|model|dangerously|bypass/);
    expect(args.slice(-2)).toEqual(['--add-dir', '/b']);
  });

  it('passes the rules the user switched on, and makes them count in a conversation that has begun', () => {
    expect(chatArgs({ dirs: ['/a'], mode: 'settings', rules: 'Be brief', keepsRules: true }).slice(-4)).toEqual(['--append-system-prompt', 'Be brief', '--system-prompt-snapshot', 'off']);
    // An older Claude Code does not start with an option it does not know.
    expect(chatArgs({ dirs: ['/a'], mode: 'settings', rules: 'Be brief' }).slice(-2)).toEqual(['--append-system-prompt', 'Be brief']);
  });

  it('passes the chosen mode and the conversation to continue', () => {
    expect(chatArgs({ dirs: ['/a'], mode: 'ask', resume: 's1' }).slice(-4)).toEqual(['--permission-mode', 'default', '--resume', 's1']);
  });
});

describe('the permission card says what the change alone would hide', () => {
  const notes = (tool: string, input: object, files: Record<string, string> = {}) => {
    const t = setup(files);
    return items(t.feed(ask('r', tool, input))).map((i) => (i.kind === 'permission' ? i.notes : null))[0];
  };

  it('every place of a text, a file it cannot show, notebook cells and special commands', () => {
    const edit = { file_path: '/ws/a.ts', old_string: 'x', new_string: 'y' };
    expect(notes('Edit', edit, { '/ws/a.ts': 'x x x' })).toBeUndefined();
    expect(notes('Edit', { ...edit, replace_all: true }, { '/ws/a.ts': 'x x x' })?.[0]).toContain(': 3.');
    expect(notes('MultiEdit', { file_path: '/ws/a.ts', edits: [{ old_string: 'a', replace_all: true }, { old_string: 'b' }] })?.[0]).toContain('1 of these 2');
    expect(notes('Write', { file_path: '/ws/new.ts', content: 'x' })).toBeUndefined();
    expect(notes('Write', { file_path: '/ws/big.ts', content: 'x' }, { '/ws/big.ts': undefined as unknown as string })?.[0]).toContain('already exists');
    expect(notes('NotebookEdit', { notebook_path: '/ws/n.ipynb', cell_id: 'c1', edit_mode: 'delete' })?.[0]).toContain('Deletes the notebook cell "c1"');
    expect(notes('Bash', { command: 'ls' })).toBeUndefined();
    expect(notes('Bash', { command: 'ls', dangerouslyDisableSandbox: true })?.[0]).toContain('sandbox');
  });

  it('shows all of a tool it does not know, not only its command', () => {
    const [item] = items(setup().feed(ask('r', 'mcp__x__run', { command: 'ls', host: 'prod' })));
    expect(item).toMatchObject({ command: expect.stringContaining('prod') });
  });
});
