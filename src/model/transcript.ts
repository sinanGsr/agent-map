// Claude Code writes every session to a file of its own. This turns the lines of one such file into the same
// events the hooks report, so that the map can follow Claude without anything being installed.
// Pure: no `vscode` import, so it is unit-tested.
import { promptOf } from '../chat/history';
import { filePathOf, isObject, objects, resultFacts, str, type Json } from '../chat/toolFacts';
import type { AgentEvent } from './events';

export interface TranscriptEnv {
  /** The path a tool names, and the folder it ran in -> path as in the change sets. Undefined: not in the project. */
  relative(file: string, cwd: string | undefined): string | undefined;
}

const PROMPT_MAX = 300;
const INTERRUPTED = '[Request interrupted by user';

export class TranscriptReader {
  /** Tool calls without a result yet. */
  private readonly calls = new Map<string, { tool: string; input: Json; path?: string }>();

  constructor(
    private readonly session: string,
    private readonly env: TranscriptEnv,
  ) {}

  /** Broken and unknown lines give nothing: the format is Claude Code's own and may change. */
  line(text: string): AgentEvent[] {
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch {
      return [];
    }
    if (!isObject(m) || m.isSidechain === true || !isObject(m.message)) return [];
    const ts = Date.parse(str(m.timestamp) ?? '');
    if (Number.isNaN(ts)) return [];
    if (m.type === 'assistant') return this.assistant(m, m.message, ts);
    if (m.type === 'user') return this.user(m, m.message, ts);
    return [];
  }

  private assistant(m: Json, message: Json, ts: number): AgentEvent[] {
    const events: AgentEvent[] = [];
    for (const b of objects(message.content)) {
      const id = str(b.id);
      const tool = str(b.name);
      if (b.type !== 'tool_use' || !id || !tool) continue;
      const input = isObject(b.input) ? b.input : {};
      const file = filePathOf(input);
      const path = file && this.env.relative(file, str(m.cwd));
      this.calls.set(id, { tool, input, path });
      events.push({ kind: 'tool', phase: 'pre', ts, session: this.session, id, tool, path, added: 0, removed: 0 });
    }
    const why = str(message.stop_reason);
    if (why && why !== 'tool_use' && why !== 'pause_turn') events.push({ kind: 'stop', ts, session: this.session });
    return events;
  }

  private user(m: Json, message: Json, ts: number): AgentEvent[] {
    const session = this.session;
    const blocks = objects(message.content);
    const events = blocks.flatMap((b): AgentEvent[] => {
      const id = str(b.tool_use_id);
      const call = id && this.calls.get(id);
      if (b.type !== 'tool_result' || !id || !call) return [];
      this.calls.delete(id);
      if (b.is_error === true) return [];
      const { added, removed, created } = resultFacts(call.tool, call.input, m.toolUseResult);
      const tool = { kind: 'tool' as const, ts, session, id, tool: call.tool, path: call.path, added, removed };
      return [{ ...tool, phase: 'pre', existed: created === undefined ? undefined : !created }, { ...tool, phase: 'post' }];
    });
    const text = str(message.content) ?? blocks.map((b) => str(b.text) ?? '').join('');
    if (text.startsWith(INTERRUPTED)) return [...events, { kind: 'stop', ts, session }];
    const prompt = promptOf(m);
    if (prompt) events.push({ kind: 'prompt', ts, session, prompt: prompt.text.slice(0, PROMPT_MAX) });
    return events;
  }
}
