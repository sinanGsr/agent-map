// The agents Claude starts for parts of the work, as Claude Code reports them. They usually run in the background:
// the result of the "Agent" tool then only says "launched", and the end comes as a message about its task.
// Pure, unit-tested.
import { AGENT_COLORS, type ChatAgent } from '../shared/chat';
import { isObject, str, type Json } from './toolFacts';

const NAME_MAX = 80;
const DOING_MAX = 90;
/** "Task" is what older versions call it. */
export const isAgentTool = (tool: string): boolean => tool === 'Agent' || tool === 'Task';

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s);

export class Agents {
  private readonly all = new Map<string, ChatAgent>();
  /** Claude Code's id of the task -> ours, which is the id of the tool call. */
  private readonly tasks = new Map<string, string>();
  private started = 0;
  /** Something a view has not heard of yet. */
  private news = false;

  /** Only when there is something new. */
  take(): ChatAgent[] | undefined {
    if (!this.news) return undefined;
    this.news = false;
    return this.list();
  }
  list(): ChatAgent[] {
    return [...this.all.values()].map((a) => ({ ...a }));
  }
  has(id: string | undefined): id is string {
    return !!id && this.all.has(id);
  }
  get running(): number {
    return [...this.all.values()].filter((a) => a.status === 'running').length;
  }

  start(id: string, input: Json): void {
    const old = this.all.get(id);
    if (old?.status === 'running') return;
    const name = str(input.description) || 'Agent';
    const kind = str(input.subagent_type);
    this.all.set(id, { id, name: clip(name, NAME_MAX), ...(kind ? { kind } : {}), color: old?.color ?? this.freeColor(), status: 'running' });
    this.news = true;
  }

  doing(id: string, text: string): void {
    const a = this.all.get(id);
    const doing = clip(text.replace(/\s+/g, ' ').trim(), DOING_MAX);
    if (a?.status !== 'running' || a.doing === doing) return;
    a.doing = doing;
    this.news = true;
  }

  /** True: it was running until now. */
  end(id: string | undefined, ok: boolean): boolean {
    const a = id ? this.all.get(id) : undefined;
    if (a?.status !== 'running') return false;
    a.status = ok ? 'done' : 'failed';
    delete a.doing;
    this.news = true;
    return true;
  }

  /** A message about a background task. Returns the agent that ended with it. */
  task(m: Json): string | undefined {
    const task = str(m.task_id);
    switch (m.subtype) {
      case 'task_started': {
        const id = str(m.tool_use_id);
        // Commands in the background are tasks too.
        if (!task || !id || m.task_type !== 'local_agent') return undefined;
        this.tasks.set(task, id);
        this.start(id, m); // also when an agent that was done gets more work
        return undefined;
      }
      case 'task_updated':
      case 'task_notification': {
        const status = str(m.status) ?? str(isObject(m.patch) ? m.patch.status : undefined);
        const id = task && this.tasks.get(task);
        return id && status && /^(completed|failed|stopped|killed)$/.test(status) && this.end(id, status === 'completed') ? id : undefined;
      }
    }
    return undefined;
  }

  /** Their ids for Claude Code, to stop them. */
  runningTasks(): string[] {
    return [...this.tasks].filter(([, id]) => this.all.get(id)?.status === 'running').map(([task]) => task);
  }

  /** New work begins: what is finished belongs to the old one. */
  clearFinished(): void {
    for (const [id, a] of this.all) {
      if (a.status === 'running') continue;
      this.all.delete(id);
      this.news = true;
    }
  }

  endAll(): string[] {
    return [...this.all.keys()].filter((id) => this.end(id, false));
  }

  private freeColor(): number {
    const used = new Set([...this.all.values()].filter((a) => a.status === 'running').map((a) => a.color));
    for (let i = 0; i < AGENT_COLORS; i++) {
      const color = (this.started + i) % AGENT_COLORS;
      if (used.has(color)) continue;
      this.started = color + 1;
      return color;
    }
    return this.started++ % AGENT_COLORS;
  }
}
