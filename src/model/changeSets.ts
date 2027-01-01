// Groups agent events into "change sets": one per prompt, holding an ordered trail of steps.
// Pure: no `vscode` import, so it is unit-tested.
import type { FileState } from '../shared/messages';
import type { AgentEvent } from './events';

export type { FileState };
export type Action = 'read' | 'edit' | 'create' | 'delete';

export interface Step {
  /** 1-based position in the trail. */
  n: number;
  ts: number;
  action: Action;
  path: string;
  /** Claude Code tool name, or FS_TOOL when only the file watcher saw it (Bash, codegen, formatters). */
  tool: string;
  added: number;
  removed: number;
}

export interface ChangeSet {
  id: string;
  session: string;
  /** Prompt shortened for display. */
  label: string;
  prompt: string;
  transcript?: string;
  startedAt: number;
  lastActivity: number;
  /** Set by the Stop hook. Null while Claude is still working on the prompt. */
  endedAt: number | null;
  steps: Step[];
  /** Strongest thing that happened to each file in this set. */
  files: Map<string, FileState>;
}

export const FS_TOOL = 'fs';
export const STALE_MS = 5 * 60_000;
const LABEL_MAX = 80;

export function makeLabel(prompt: string): string {
  const flat = prompt.replace(/\s+/g, ' ').trim();
  if (!flat) return '(empty prompt)';
  if (flat.length <= LABEL_MAX) return flat;
  const cut = flat.slice(0, LABEL_MAX);
  const space = cut.lastIndexOf(' ');
  return (space > LABEL_MAX * 0.6 ? cut.slice(0, space) : cut) + '…';
}

/** Which tools count as steps on the trail. Search tools (Grep, Glob) and Bash have no single file. */
export function toolAction(tool: string, existed: boolean | undefined): Action | null {
  switch (tool) {
    case 'Read':
      return 'read';
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return 'edit';
    case 'Write':
      // The hook checks existence in PreToolUse, before Write runs. Unknown means "assume edit":
      // calling a file "created" when it was not is the more misleading mistake.
      return existed === false ? 'create' : 'edit';
    default:
      return null;
  }
}

/** Combine what already happened to a file with a new action. */
export function mergeState(prev: FileState | undefined, action: Action): FileState {
  switch (action) {
    case 'read':
      return prev ?? 'read';
    case 'edit':
      if (prev === 'created') return 'created';
      return 'edited';
    case 'create':
      // Deleted and then written again: the file exists as before, but different.
      return prev === 'deleted' ? 'edited' : 'created';
    case 'delete':
      return 'deleted';
  }
}

export function summarize(set: ChangeSet): string {
  const counts: Record<FileState, number> = { read: 0, edited: 0, created: 0, deleted: 0 };
  for (const state of set.files.values()) counts[state]++;
  const parts = (['read', 'edited', 'created', 'deleted'] as const)
    .filter((k) => counts[k] > 0)
    .map((k) => `${k} ${counts[k]}`);
  return parts.length ? parts.join(', ') : 'no file activity yet';
}

export class ChangeSetStore {
  /** Oldest first. */
  readonly sets: ChangeSet[] = [];
  /** The open change set of each Claude session: two terminals in one project stay separate. */
  private readonly current = new Map<string, ChangeSet>();
  /** PreToolUse(Write) "did the file exist", waiting for the matching PostToolUse. */
  private readonly existed = new Map<string, boolean>();
  private seq = 0;

  constructor(private readonly maxSets = 200) {}

  /** Apply one hook event. Returns true if anything visible changed. */
  apply(e: AgentEvent): boolean {
    switch (e.kind) {
      case 'prompt': {
        const prev = this.current.get(e.session);
        if (prev && prev.endedAt === null) prev.endedAt = e.ts;
        this.open(e.session, e.ts, e.prompt, e.transcript);
        return true;
      }
      case 'stop': {
        const set = this.current.get(e.session);
        if (!set) return false;
        set.endedAt = e.ts;
        return true;
      }
      case 'tool': {
        // Any tool call (even Bash, with no file) shows the session is alive. See running().
        const cur = this.current.get(e.session);
        // It can go on after its end without a new prompt: a background agent wakes Claude, or a test run was very long.
        const woke = !!cur && (cur.endedAt === null ? e.ts - cur.lastActivity > STALE_MS : e.ts > cur.endedAt);
        if (cur && woke) cur.endedAt = null;
        if (cur) cur.lastActivity = Math.max(cur.lastActivity, e.ts);
        if (!e.path) return woke;
        const key = e.id ?? `${e.session}|${e.path}`;
        if (e.phase === 'pre') {
          if (e.existed !== undefined) {
            if (this.existed.size > 1000) this.existed.clear(); // pre without post (denied tool)
            this.existed.set(key, e.existed);
          }
          return woke;
        }
        const action = toolAction(e.tool, this.existed.get(key));
        this.existed.delete(key);
        if (!action) return woke;
        const set = cur ?? this.open(e.session, e.ts, '', undefined, 'Earlier activity');
        this.addStep(set, { ts: e.ts, action, path: e.path, tool: e.tool, added: e.added, removed: e.removed });
        return true;
      }
    }
  }

  /**
   * A file changed on disk, seen by the watcher (not by a tool hook). Attributed to the
   * running change set, unless a tool event already explained it. The caller delays this
   * call a little so the matching hook line has time to arrive first.
   */
  applyFs(kind: 'create' | 'change' | 'delete', path: string, ts: number): boolean {
    const set = this.running(ts);
    if (!set) return false;
    const state = set.files.get(path);
    if (kind === 'create' && (state === 'created' || state === 'edited')) return false;
    if (kind === 'change' && (state === 'created' || state === 'edited' || state === 'deleted')) return false;
    if (kind === 'delete' && state === 'deleted') return false;
    const action: Action = kind === 'create' ? 'create' : kind === 'delete' ? 'delete' : 'edit';
    this.addStep(set, { ts, action, path, tool: FS_TOOL, added: 0, removed: 0 });
    return true;
  }

  /**
   * The most recently active change set that has not received Stop yet. Stop does not fire
   * when the user interrupts Claude, so a set with no hook event for STALE_MS counts as finished;
   * otherwise every later edit by hand would be blamed on the agent.
   * `now` may be a moment ago: the watcher's last files are looked at when the set has already ended.
   */
  running(now: number): ChangeSet | undefined {
    let best: ChangeSet | undefined;
    for (const set of this.current.values()) {
      if ((set.endedAt !== null && set.endedAt <= now) || now - set.lastActivity > STALE_MS) continue;
      if (!best || set.lastActivity > best.lastActivity) best = set;
    }
    return best;
  }

  isRunning(set: ChangeSet, now: number): boolean {
    return set.endedAt === null && now - set.lastActivity <= STALE_MS;
  }

  newest(): ChangeSet | undefined {
    return this.sets[this.sets.length - 1];
  }

  get(id: string): ChangeSet | undefined {
    return this.sets.find((s) => s.id === id);
  }

  private open(session: string, ts: number, prompt: string, transcript?: string, label?: string): ChangeSet {
    const set: ChangeSet = {
      id: `${ts}-${++this.seq}`,
      session,
      label: label ?? makeLabel(prompt),
      prompt,
      transcript,
      startedAt: ts,
      lastActivity: ts,
      endedAt: null,
      steps: [],
      files: new Map(),
    };
    this.sets.push(set);
    this.current.set(session, set);
    while (this.sets.length > this.maxSets) {
      const dropped = this.sets.shift()!;
      if (this.current.get(dropped.session) === dropped) this.current.delete(dropped.session);
    }
    return set;
  }

  private addStep(set: ChangeSet, s: Omit<Step, 'n'>): void {
    set.lastActivity = s.ts;
    set.files.set(s.path, mergeState(set.files.get(s.path), s.action));
    // Reading a file in five chunks is one step on the trail, not five.
    const last = set.steps[set.steps.length - 1];
    if (last && last.path === s.path && last.action === s.action) {
      last.added += s.added;
      last.removed += s.removed;
      last.ts = s.ts;
      return;
    }
    set.steps.push({ ...s, n: set.steps.length + 1 });
  }
}
