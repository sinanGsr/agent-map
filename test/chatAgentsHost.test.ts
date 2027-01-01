import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Agents } from '../src/chat/agents';
import { stateOf } from '../src/chat/changes';
import { CommandSteps, placesOf, type Command } from '../src/chat/commandSteps';
import { Protocol, type ProtocolEvent } from '../src/chat/protocol';

const env = { resolve: (p: string) => `/ws/${p}`, fileKey: (a: string) => `ws${a.slice(3)}`, shortPath: (a: string) => a.slice(4), exists: () => true, read: () => undefined };
const call = (id: string, name: string, input: object, parent: string | null = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } });
const done = (id: string, details: object = {}, parent: string | null = null) => ({ type: 'user', parent_tool_use_id: parent, tool_use_result: details, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const task = (subtype: string, more: object) => ({ type: 'system', subtype, task_id: 'k', ...more });
const result = { type: 'result', subtype: 'success', result: 'x' };
const start = { type: 'stream_event', event: { type: 'message_start' } };

function setup() {
  const p = new Protocol(env);
  p.sent('u', 'go');
  return { p, feed: (...lines: object[]) => lines.flatMap((l) => p.line(JSON.stringify(l))) };
}
const kinds = (evs: ProtocolEvent[], type: string) => evs.filter((e) => e.type === type);
const launch = [call('A', 'Agent', { description: 'Fix login', subagent_type: 'Explore' }), task('task_started', { tool_use_id: 'A', task_type: 'local_agent' }), done('A', { isAsync: true })];

describe('agents of Claude', () => {
  it('follows a real recording of two agents in the background as one piece of work', () => {
    const { p } = setup();
    const evs = readFileSync(path.join(__dirname, 'fixtures/twoAgents.jsonl'), 'utf8').trim().split('\n').flatMap((l) => {
      const out = p.line(l);
      for (const e of out) if (e.type === 'step' && e.step.agent) expect(p.currentAgents().agents.some((a) => a.id === e.step.agent)).toBe(true);
      return out;
    });
    expect(kinds(evs, 'turnEnd')).toHaveLength(1);
    expect(kinds(evs, 'step').filter((e) => e.type === 'step' && e.step.action === 'done')).toHaveLength(1);
    expect(p.busy).toBe(false);
    const { agents } = p.currentAgents();
    expect(agents.map((a) => [a.name, a.status, a.color])).toEqual([['Add line to users routes', 'done', 0], ['Add line to trips routes', 'done', 1]]);
    const starts = evs.flatMap((e) => (e.type === 'toolStart' && e.tool === 'Bash' ? [e.agent] : []));
    expect(starts).toEqual(agents.map((a) => a.id));
  });

  it('gives each step its agent, and lets Claude think meanwhile', () => {
    const { p, feed } = setup();
    const evs = feed(...launch, call('t', 'Read', { file_path: 'a.ts' }, 'A'));
    expect(evs.at(-1)).toMatchObject({ type: 'step', step: { agent: 'A', file: 'ws/a.ts' } });
    expect(p.currentAgents()).toMatchObject({ agents: [{ name: 'Fix login', kind: 'Explore', doing: 'Reading a.ts' }], steps: [{ agent: 'A' }] });
    expect(p.currentStep()?.action).toBe('think');
  });

  it('is done with an agent in the foreground when its result comes', () => {
    const { p, feed } = setup();
    feed(call('A', 'Task', { description: 'x' }), done('A'));
    expect(p.currentAgents().agents[0].status).toBe('done');
    feed(result);
    expect(p.busy).toBe(false);
  });

  it('keeps the question of an agent open after Claude itself has answered', () => {
    const { p, feed } = setup();
    feed(...launch, call('t', 'Bash', { command: 'rm x' }, 'A'),
      { type: 'control_request', request_id: 'r', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm x' }, tool_use_id: 't' } });
    const evs = feed(result);
    expect(evs.filter((e) => e.type === 'item' && e.item.kind === 'permission')).toEqual([]);
    expect(p.answer('ask-r', true).some((e) => e.type === 'reply')).toBe(true);
  });

  it('ends at once after Stop, when nobody wakes Claude up', () => {
    const { p, feed } = setup();
    feed(...launch, result);
    expect([p.busy, p.awaitsWake, p.runningTasks()]).toEqual([true, false, ['k']]);
    p.stopping = true;
    const evs = feed(task('task_updated', { patch: { status: 'killed' } }), task('task_notification', { status: 'stopped' }));
    expect(p.busy).toBe(false);
    expect(kinds(evs, 'turnEnd')).toHaveLength(1);
    expect(p.currentAgents().agents[0].status).toBe('failed');
  });

  it('waits for a slow first word, but not for one that never comes', () => {
    const { p, feed } = setup();
    feed(...launch, result, task('task_notification', { status: 'completed' }));
    expect(p.awaitsWake).toBe(true);
    feed({ type: 'system', subtype: 'init', session_id: 's' });
    expect(p.awaitsWake).toBe(false);
    expect(p.noWake()).toEqual([]);
    feed(start, result);
    expect(p.busy).toBe(false);
  });

  it('a new message forgets the finished ones and keeps the others', () => {
    const { p, feed } = setup();
    feed(...launch, call('B', 'Agent', { description: 'two' }), done('B'), result);
    p.sent('u2', 'more');
    expect(p.currentAgents().agents.map((a) => a.name)).toEqual(['Fix login']);
  });

  it('commands in the background are no agents, and running ones have different colors', () => {
    const a = new Agents();
    a.task(task('task_started', { tool_use_id: 'x', task_type: 'local_bash' }));
    expect(a.list()).toEqual([]);
    for (let i = 0; i < 6; i++) a.start(`${i}`, {});
    a.end('2', true);
    a.start('7', {});
    expect(new Set(a.list().filter((x) => x.status === 'running').map((x) => x.color)).size).toBe(6);
  });
});

describe('steps of commands', () => {
  const text = (t: string) => stateOf(new TextEncoder().encode(t));
  const cmd = (agent: string | undefined, t: string, from = 0): Command => ({ from, to: 100, agent, text: t });
  const steps = () => new CommandSteps((abs) => (abs.startsWith('/ws/') ? abs.slice(1) : undefined));

  it('makes a step for each separate place, with its line', () => {
    expect(placesOf('a\nb\nc\nd\n', 'A\nb\nc\nd\ne\n')).toEqual([
      { line: 1, before: 'a', after: 'A', added: 1, removed: 1 }, { line: 5, before: '', after: 'e', added: 1, removed: 0 }]);
    expect(placesOf('a\nb\nc\n', 'a\nc\n')).toEqual([{ line: 2, before: 'b', after: '', added: 0, removed: 1 }]);
  });

  it('only tells what is new since the last look, and not what an edit tool has shown', () => {
    const s = steps();
    const f = (now: string) => [{ abs: '/ws/a.ts', before: text('1\n'), now: text(now), at: 50 }];
    expect(s.take(f('2\n'), [cmd(undefined, 'sed')])).toMatchObject([{ before: '1', after: '2' }, { phase: 'end', added: 1 }]);
    expect(s.take(f('2\n'), [cmd(undefined, 'sed')])).toEqual([]);
    expect(s.take(f('2\n3\n'), [cmd(undefined, 'sed')])).toMatchObject([{ before: '', after: '3' }, {}]);
    s.shown('/ws/a.ts', text('4\n'));
    expect(s.take(f('4\n'), [cmd(undefined, 'sed')])).toEqual([]);
    expect(s.take([{ abs: '/other/a.ts', before: text('1'), now: text('2'), at: 50 }], [cmd(undefined, 'x')])).toEqual([]);
  });

  it('knows which agent it was, or says nothing', () => {
    const who = (...c: Command[]) => steps().take([{ abs: '/ws/a.ts', before: { kind: 'missing' }, now: text('x'), at: 50 }], c)[0].agent;
    expect(who(cmd('A', 'sed a.ts'), cmd('B', 'sed b.ts'))).toBe('A');
    expect(who(cmd('A', './run'), cmd('B', './run', 80))).toBe('A');
    expect(who(cmd('A', './run'), cmd('B', './run'))).toBeUndefined();
  });
});
