// Turns the stream-json lines of Claude Code into chat entries, cursor steps and "is it busy".
// Pure: no `vscode`, no file system (see ToolEnv), so it is unit-tested with recorded lines.
// Unknown and broken lines are skipped: a newer Claude Code must not break the chat.
import type { AgentStep, ChatAgent, ChatItem, ChatUsage } from '../shared/chat';
import { Agents, isAgentTool } from './agents';
import { parseLimits } from './info';
import {
  actionOf, changeFacts, detailOf, filePathOf, isObject, isSilent, objects, questionsOf, resultFacts, reviewOf, str,
  type Json, type ToolEnv,
} from './toolFacts';

export type ProtocolEvent =
  | { type: 'item'; item: ChatItem }
  | { type: 'step'; step: AgentStep }
  | { type: 'agents'; agents: ChatAgent[] }
  | { type: 'usage'; usage: ChatUsage }
  /** To be written to Claude Code as one line. */
  | { type: 'reply'; message: Json }
  | { type: 'session'; id: string }
  /** Claude Code itself switched its permission mode, e.g. after a plan was approved. */
  | { type: 'mode'; mode: string }
  /** Answer to a control request of ours. */
  | { type: 'response'; id: string; error?: string; data?: unknown }
  /** The same facts the hooks would report, for the change sets. */
  | { type: 'turnStart'; prompt: string }
  | { type: 'turnEnd' }
  | { type: 'toolStart'; id: string; tool: string; abs?: string; agent?: string; input: Json }
  /** The tool runs any moment now: its call is complete, or the user has just allowed it. */
  | { type: 'toolReady'; id: string }
  /** `result`: Claude Code's structured result, only when it is clear that it belongs to this tool. */
  | { type: 'toolEnd'; id: string; tool: string; abs?: string; ok: boolean; existed?: boolean; added: number; removed: number; input: Json; result?: unknown };

type ToolItem = Extract<ChatItem, { kind: 'tool' }>;
type TextItem = Extract<ChatItem, { kind: 'assistant' }>;
type PermissionItem = Extract<ChatItem, { kind: 'permission' }>;

interface Tool {
  id: string;
  name: string;
  input: Json;
  abs?: string;
  existed?: boolean;
  /** Only for tools of the main conversation: subagents move the cursor, but do not fill the chat. */
  item?: ToolItem;
  step?: AgentStep;
  /** Set for everything a subagent does, also one we know nothing else about. */
  parent?: string;
  /** The complete call has been handled, not just the streamed beginning. */
  complete: boolean;
}

/** A content block that is still streaming. */
type Block = { kind: 'text'; item: TextItem } | { kind: 'tool'; id: string; name: string; json: string; done: boolean } | { kind: 'other' };

interface Waiting {
  item: PermissionItem;
  input: Json;
  toolId?: string;
  step: AgentStep;
}

/** A path never needs more of the streamed JSON than this; the rest may be a whole new file. */
const EARLY_JSON_MAX = 8000;
const ERROR_MAX = 300;

export class Protocol {
  /** Claude is working, or will as soon as it reads what we sent. */
  busy = false;
  /** Set when the user pressed Stop, so that the abort is not shown as an error. */
  stopping = false;

  private inTurn = false;
  /** Claude has answered, but its agents still work in the background. They wake it up when they are done. */
  private resting = false;
  /** An agent finished after the last request to the model went out, so Claude does not know yet. */
  private untold = false;
  /** Older versions do not say when a request goes out; then its first word has to do. */
  private reportsRequests = false;
  /** It is going on with their results; its first word may take a while. */
  private woken = false;
  private readonly agents = new Agents();
  /** Claude Code has started on this turn, so a result will come. */
  private started = false;
  private seq = 0;
  private out: ProtocolEvent[] = [];
  /** Messages Claude Code has not started on. 'sent': it has not confirmed them either. */
  private readonly unread = new Map<string, { text: string; state: 'sent' | 'queued' }>();
  /** Older versions do not report on messages; then the first result ends the turn. */
  private reportsMessages = false;
  private readonly tools = new Map<string, Tool>();
  private readonly waiting = new Map<string, Waiting>();
  private readonly denied = new Set<string>();
  /** By thread (main or subagent) and block index. */
  private readonly blocks = new Map<string, Block>();
  /** Streamed texts whose final version has not arrived yet, oldest first. */
  private streaming: TextItem[] = [];
  private lastText = '';
  private last: AgentStep | undefined;

  constructor(
    private readonly env: ToolEnv,
    /** Makes ids unique when one conversation goes through several of these. */
    private readonly prefix = '',
  ) {}

  /** The agents of this work, and what the running ones do: for a webview that was just (re)loaded. */
  currentAgents(): { agents: ChatAgent[]; steps: AgentStep[] } {
    return { agents: this.agents.list(), steps: [...this.tools.values()].flatMap((t) => (t.step?.agent ? [t.step] : [])) };
  }

  runningTasks(): string[] {
    return this.agents.runningTasks();
  }

  /** All agents are done, and Claude should go on with that any moment. It does not always: see `noWake`. */
  get awaitsWake(): boolean {
    return this.resting && !this.woken && !this.agents.running;
  }
  /** Nothing came: then this was the end. */
  noWake(): ProtocolEvent[] {
    if (this.awaitsWake) {
      this.endTurn();
      this.goIdle();
    }
    return this.flush();
  }

  /** The step to show to a webview that was just (re)loaded. */
  currentStep(): AgentStep | undefined {
    if (!this.busy) return undefined;
    const open = [...[...this.waiting.values()].map((w) => w.step), ...[...this.tools.values()].reverse().flatMap((t) => (t.step && !t.step.agent ? [t.step] : []))];
    return open[0] ?? (this.last?.action === 'think' ? this.last : { id: `${this.prefix}think`, phase: 'start', action: 'think' });
  }

  /** The user sent a message. Its id comes back in Claude Code's reports. */
  sent(id: string, text: string, images = 0): ProtocolEvent[] {
    this.busy = true;
    this.unread.set(id, { text, state: 'sent' });
    this.item({ id, kind: 'user', text, ...(images ? { images } : {}) });
    if (!this.inTurn || this.resting) this.beginTurn(text || 'Image');
    return this.flush();
  }

  /** Messages that can still be taken back: id and text. */
  unreadMessages(): [string, string][] {
    return [...this.unread].map(([id, m]) => [id, m.text]);
  }

  /** The user's answer to a permission entry. Nothing happens if it is no longer waiting. */
  answer(itemId: string, allow: boolean, answers?: Record<string, string>): ProtocolEvent[] {
    const found = [...this.waiting].find(([, w]) => w.item.id === itemId);
    if (!found) return [];
    const [requestId, w] = found;
    const ok = allow && (!w.item.questions || !!answers);
    if (!ok && w.toolId) this.denied.add(w.toolId);
    if (ok && w.toolId && this.tools.has(w.toolId)) this.push({ type: 'toolReady', id: w.toolId }); // before the reply: after it, the tool runs
    const response = ok
      ? { behavior: 'allow', updatedInput: w.item.questions ? { ...w.input, answers } : w.input }
      : { behavior: 'deny', message: 'The user denied this.' };
    this.push({ type: 'reply', message: { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } } });
    this.settle(requestId, ok);
    return this.flush();
  }

  /** The process is gone, or the conversation was dropped: nothing may stay "running". */
  close(): ProtocolEvent[] {
    this.unread.clear();
    this.endTurn();
    this.goIdle();
    return this.flush();
  }

  line(line: string): ProtocolEvent[] {
    let m: unknown;
    try {
      m = JSON.parse(line);
    } catch {
      return [];
    }
    return isObject(m) ? this.parsed(m) : this.flush();
  }

  /** For lines that were parsed already, as in a saved conversation. */
  parsed(m: Json): ProtocolEvent[] {
    this.message(m);
    return this.flush();
  }

  private message(m: Json): void {
    const parent = str(m.parent_tool_use_id);
    switch (m.type) {
      case 'system': {
        const session = str(m.session_id);
        if (m.subtype === 'init' && session) this.push({ type: 'session', id: session });
        if (m.subtype === 'init' && this.resting) this.woken = true;
        const mode = str(m.permissionMode);
        // At the start as well: an organization can switch a mode off, and then Claude Code uses another one.
        if ((m.subtype === 'status' || m.subtype === 'init') && mode) this.push({ type: 'mode', mode });
        if (m.status === 'requesting') {
          this.reportsRequests = true;
          this.untold = false;
        }
        const ended = this.agents.task(m);
        if (ended) this.agentEnded(ended);
        break;
      }
      case 'command_lifecycle':
        this.lifecycle(str(m.command_uuid), str(m.state));
        break;
      case 'stream_event':
        if (isObject(m.event)) this.stream(m.event, parent);
        break;
      case 'assistant':
        for (const block of contentOf(m)) {
          if (block.type === 'text' && !parent) this.finalText(str(block.text) ?? '');
          if (block.type === 'tool_use') this.toolCall(block, parent);
        }
        break;
      case 'user': {
        const results = contentOf(m).filter((b) => b.type === 'tool_result');
        // The structured result belongs to one tool; with several in a message it is unclear to which.
        for (const r of results) this.toolResult(r, results.length === 1 ? m.tool_use_result : undefined);
        break;
      }
      case 'control_request':
        this.controlRequest(m);
        break;
      case 'control_cancel_request':
        this.settle(str(m.request_id) ?? '', false);
        break;
      case 'control_response': {
        const r = isObject(m.response) ? m.response : {};
        const id = str(r.request_id);
        if (id) this.push({ type: 'response', id, ...(r.subtype === 'error' ? { error: str(r.error) ?? 'failed' } : { data: r.response }) });
        break;
      }
      case 'rate_limit_event': {
        const usage = parseLimits(m.rate_limit_info);
        if (usage) this.push({ type: 'usage', usage });
        break;
      }
      case 'result':
        this.result(m);
        break;
    }
  }

  // --- turns ---

  private beginTurn(prompt: string): void {
    this.busy = true;
    this.inTurn = true;
    this.resting = this.untold = false;
    if (prompt) this.agents.clearFinished();
    this.started = false;
    this.stopping = false;
    this.lastText = '';
    this.push({ type: 'turnStart', prompt });
    this.think();
  }

  /** Claude itself is done for now, its agents are not: for the user the work goes on. */
  private rest(): void {
    for (const t of [...this.tools.values()]) if (!t.parent) this.finish(t, false, { added: 0, removed: 0 }, 'Stopped');
    for (const item of this.streaming.splice(0)) this.item({ ...item, streaming: false });
    this.resting = true;
    this.woken = false;
    this.started = false;
    this.lastText = '';
    this.think();
  }

  private agentEnded(id: string): void {
    // Stopped in the middle of something.
    for (const t of [...this.tools.values()]) if (t.parent === id) this.finish(t, false, { added: 0, removed: 0 }, 'Stopped');
    this.untold = true;
    if (!this.stopping || !this.awaitsWake) return;
    this.endTurn(); // after Stop nobody wakes Claude up
    this.goIdle();
  }

  /** Close what the turn left open. Interrupted calls never get a result of their own. */
  private endTurn(): void {
    this.agents.endAll();
    this.resting = this.untold = false;
    for (const id of [...this.waiting.keys()]) this.settle(id, false);
    for (const t of [...this.tools.values()]) this.finish(t, false, { added: 0, removed: 0 }, 'Stopped');
    for (const item of this.streaming.splice(0)) this.item({ ...item, streaming: false });
    this.blocks.clear();
    this.denied.clear();
    if (this.inTurn) this.push({ type: 'turnEnd' });
    this.inTurn = false;
  }

  private goIdle(): void {
    if (!this.busy) return;
    this.busy = false;
    this.stopping = false;
    this.last = undefined;
    this.push({ type: 'step', step: { id: this.newId('done'), phase: 'end', action: 'done' } });
  }

  private lifecycle(id: string | undefined, state: string | undefined): void {
    this.reportsMessages = true;
    const msg = id ? this.unread.get(id) : undefined;
    if (!id || !msg) return;
    if (state === 'queued') return void (msg.state = 'queued');
    this.unread.delete(id);
    // Read in the middle of a turn, it belongs to that turn. Otherwise it starts the next one.
    if (state === 'started') {
      if (!this.inTurn || this.resting) this.beginTurn(msg.text);
      this.started = true;
    } else if (!this.unread.size && !(this.inTurn && this.started)) {
      this.endTurn(); // taken back before it began: there will be no result
      this.goIdle();
    }
  }

  private result(m: Json): void {
    const text = str(m.result) ?? '';
    const stopped = this.stopping;
    if (m.is_error === true || (str(m.subtype) ?? 'success') !== 'success') {
      const errors = Array.isArray(m.errors) ? m.errors.filter((e) => typeof e === 'string').join('\n') : '';
      const why = text || errors || `Claude Code stopped (${str(m.subtype) ?? 'unknown reason'}).`;
      // Limits and login problems also come as a normal answer: do not say it twice.
      if (!stopped && why !== this.lastText) this.item({ id: this.newId('notice'), kind: 'notice', level: 'error', text: why });
    } else if (text && !this.lastText) {
      this.item({ id: this.newId('text'), kind: 'assistant', text }); // e.g. the output of a slash command
    }
    const goesOn = this.agents.running > 0 || (this.untold && !stopped);
    if (goesOn) this.rest();
    else this.endTurn();
    for (const id of Array.isArray(m.user_message_uuids) ? m.user_message_uuids : []) this.unread.delete(id);
    // A message sent during the turn may get a turn of its own right after this result.
    if (!this.reportsMessages) this.unread.clear();
    if (!this.unread.size && !goesOn) this.goIdle();
  }

  // --- text ---

  private stream(e: Json, parent: string | undefined): void {
    const key = `${parent ?? ''}#${String(e.index)}`;
    switch (e.type) {
      case 'message_start':
        // Also without a message from us: a background task that finished wakes Claude up.
        if (parent) break;
        if (!this.inTurn) this.beginTurn('');
        this.resting = false;
        if (!this.reportsRequests) this.untold = false;
        this.started = true;
        break;
      case 'content_block_start': {
        const b = isObject(e.content_block) ? e.content_block : {};
        const id = str(b.id);
        const name = str(b.name);
        if (b.type === 'tool_use' && id && name) this.blocks.set(key, { kind: 'tool', id, name, json: '', done: false });
        else if (b.type === 'text' && !parent) {
          const item: TextItem = { id: this.newId('text'), kind: 'assistant', text: str(b.text) ?? '', streaming: true };
          this.streaming.push(item);
          this.blocks.set(key, { kind: 'text', item });
          this.think();
        } else {
          this.blocks.set(key, { kind: 'other' });
          if (!parent) this.think();
        }
        break;
      }
      case 'content_block_delta': {
        const block = this.blocks.get(key);
        const d = isObject(e.delta) ? e.delta : {};
        if (block?.kind === 'text' && d.type === 'text_delta') {
          block.item.text += str(d.text) ?? '';
          if (this.streaming.includes(block.item)) this.item({ ...block.item });
        } else if (block?.kind === 'tool' && !block.done && d.type === 'input_json_delta') {
          block.json += str(d.partial_json) ?? '';
          this.earlyTool(block, parent);
        }
        break;
      }
      case 'content_block_stop':
        this.blocks.delete(key); // its final version comes as an 'assistant' message
        break;
    }
  }

  private finalText(text: string): void {
    const item = this.streaming.shift();
    if (!item && !text) return;
    this.lastText = text;
    this.item({ id: item?.id ?? this.newId('text'), kind: 'assistant', text: text || (item?.text ?? ''), streaming: false });
  }

  // --- tools ---

  /** The path comes first in the call, long before the text of an edit: move the cursor there already. */
  private earlyTool(block: Extract<Block, { kind: 'tool' }>, parent: string | undefined): void {
    const m = /"(file_path|notebook_path)"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(block.json);
    if (!m) {
      block.done = block.json.length > EARLY_JSON_MAX;
      return;
    }
    block.done = true;
    try {
      this.startTool(block.id, block.name, { [m[1]]: JSON.parse(m[2]) as string }, parent, false);
    } catch {
      // Not valid JSON after all: the complete call follows anyway.
    }
  }

  private toolCall(block: Json, parent: string | undefined): void {
    const id = str(block.id);
    const name = str(block.name);
    if (id && name) this.startTool(id, name, isObject(block.input) ? block.input : {}, parent, true);
  }

  private startTool(id: string, name: string, input: Json, parent: string | undefined, complete: boolean): void {
    let t = this.tools.get(id);
    if (t?.complete) return;
    const isNew = !t;
    if (!t) {
      const file = filePathOf(input);
      const abs = file ? this.env.resolve(file) : undefined;
      // Asked as early as possible: after Write ran, the file exists either way.
      const existed = name === 'Write' && abs ? this.env.exists(abs) : undefined;
      t = { id, name, input, abs, existed, complete, parent };
      this.tools.set(id, t);
      this.push({ type: 'toolStart', id, tool: name, abs, input, ...(this.agents.has(parent) ? { agent: parent } : {}) });
    }
    t.input = input;
    t.complete = complete;
    if (!isNew) this.push({ type: 'toolReady', id });
    if (isSilent(name)) return;

    if (!parent && isNew) {
      const file = t.abs && this.env.fileKey(t.abs);
      t.item = { id, kind: 'tool', tool: name, detail: detailOf(input, this.env), ...(file ? { file } : {}), status: 'running' };
      this.item(t.item);
    }
    if (isAgentTool(name)) {
      if (complete) this.agents.start(id, input);
      return; // its own cursor shows it
    }
    const file = t.abs && this.env.fileKey(t.abs);
    const agent = this.agents.has(parent) ? parent : undefined;
    if (agent && complete) this.agents.doing(agent, doingOf(name, t.existed, input, this.env));
    const facts = complete && t.abs ? changeFacts(name, input, t.abs, this.env) : {};
    // The same start again is only useful when it brings something new.
    if (!isNew && !Object.keys(facts).length) return;
    t.step = { id, ...(agent ? { agent } : {}), phase: 'start', action: actionOf(name, t.existed), ...(file ? { file } : {}), ...facts };
    this.step(t.step);
  }

  private toolResult(r: Json, details: unknown): void {
    const t = this.tools.get(str(r.tool_use_id) ?? '');
    if (!t) return;
    const ok = r.is_error !== true;
    const facts = ok ? resultFacts(t.name, t.input, details) : { added: 0, removed: 0 };
    this.finish(t, ok, facts, ok ? undefined : this.errorText(t, r), details);
    // "Launched" is not the end: that comes as a message about its task.
    const launched = ok && isObject(details) && (details.isAsync === true || details.status === 'async_launched');
    if (isAgentTool(t.name) && !launched) this.agents.end(t.id, ok);
    if (this.inTurn && !this.resting && !t.parent) this.think();
  }

  private errorText(t: Tool, r: Json): string {
    if (this.denied.has(t.id)) return 'Denied';
    if (this.stopping) return 'Stopped';
    const text = str(r.content) ?? objects(r.content).map((b) => str(b.text) ?? '').join('\n');
    return text.replace(/<\/?tool_use_error>/g, '').trim().slice(0, ERROR_MAX) || 'Failed';
  }

  private finish(t: Tool, ok: boolean, facts: ReturnType<typeof resultFacts>, error?: string, result?: unknown): void {
    this.tools.delete(t.id);
    const { added, removed, line } = facts;
    const existed = facts.created === undefined ? t.existed : !facts.created;
    const counts = added || removed ? { added, removed } : {};
    if (t.item) this.item({ ...t.item, ...counts, status: ok ? 'done' : 'failed', ...(error ? { error } : {}) });
    if (t.step) {
      const { before: _before, after: _after, ...step } = t.step;
      this.step({ ...step, phase: 'end', action: actionOf(t.name, existed), ...(line ? { line } : {}), ...counts, ok });
    }
    this.push({ type: 'toolEnd', id: t.id, tool: t.name, abs: t.abs, ok, existed, added, removed, input: t.input, result });
  }

  // --- permissions ---

  private controlRequest(m: Json): void {
    const requestId = str(m.request_id);
    const req = isObject(m.request) ? m.request : {};
    if (!requestId) return;
    if (req.subtype !== 'can_use_tool') {
      // Without an answer Claude Code would wait forever.
      const response = { subtype: 'error', request_id: requestId, error: 'Not supported by this client.' };
      return this.push({ type: 'reply', message: { type: 'control_response', response } });
    }
    const tool = str(req.tool_name) ?? 'Tool';
    const input = isObject(req.input) ? req.input : {};
    const toolId = str(req.tool_use_id);
    const path = filePathOf(input);
    const abs = path ? this.env.resolve(path) : undefined;
    const file = abs && this.env.fileKey(abs);
    const questions = tool === 'AskUserQuestion' ? questionsOf(input) : [];
    const item: PermissionItem = {
      id: `ask-${requestId}`,
      kind: 'permission',
      tool,
      detail: questions.length || tool === 'ExitPlanMode' ? '' : detailOf(input, this.env),
      ...(questions.length ? { questions } : reviewOf(tool, input, abs, this.env)),
      status: 'waiting',
    };
    // The cursor waits at the place of the change, so the user sees what the question is about.
    const facts = abs ? changeFacts(tool, input, abs, this.env) : {};
    const agent = this.tools.get(toolId ?? '')?.step?.agent;
    const step: AgentStep = { id: `wait-${requestId}`, ...(agent ? { agent } : {}), phase: 'start', action: 'wait', ...(file ? { file } : {}), ...facts };
    this.waiting.set(requestId, { item, input, toolId, step });
    this.item(item);
    this.step(step);
  }

  private settle(requestId: string, allowed: boolean): void {
    const w = this.waiting.get(requestId);
    if (!w) return;
    this.waiting.delete(requestId);
    this.item({ ...w.item, status: allowed ? 'allowed' : 'denied' });
    const { before: _before, after: _after, ...step } = w.step;
    this.step({ ...step, phase: 'end', ok: allowed });
  }

  // --- output ---

  /** Once per pause between tools, not per streamed word. */
  private think(): void {
    if (this.last?.action === 'think' || this.waiting.size || [...this.tools.values()].some((t) => t.step && !t.parent)) return;
    this.step({ id: this.newId('think'), phase: 'start', action: 'think' });
  }

  private step(step: AgentStep): void {
    if (!step.agent) this.last = step;
    this.push({ type: 'step', step });
  }

  private item(item: ChatItem): void {
    this.push({ type: 'item', item });
  }

  private newId(kind: string): string {
    return `${this.prefix}${kind}-${++this.seq}`;
  }

  private push(e: ProtocolEvent): void {
    this.tellAgents(); // whoever gets a step of an agent must know the agent
    this.out.push(e);
  }

  private tellAgents(): void {
    const agents = this.agents.take();
    if (agents) this.out.push({ type: 'agents', agents });
  }

  private flush(): ProtocolEvent[] {
    this.tellAgents();
    const out = this.out;
    this.out = [];
    return out;
  }
}

/** "Editing server/users.js". For a command Claude's own description of it says more than the command. */
function doingOf(tool: string, existed: boolean | undefined, input: Json, env: ToolEnv): string {
  const action = actionOf(tool, existed);
  if (action === 'run') return str(input.description) ?? detailOf(input, env);
  const verb = { read: 'Reading', search: 'Searching', edit: 'Editing', create: 'Creating' }[action as 'read'];
  return `${verb} ${detailOf(input, env)}`;
}

function contentOf(m: Json): Json[] {
  return objects(isObject(m.message) ? m.message.content : undefined);
}
