// Parsing of `.claude/agent-map/events.jsonl` (written by resources/hook.cjs).
// Pure: no `vscode` import, so it is unit-tested.

/** One raw line as the hook writes it. Short keys keep the log small. */
export interface RawHookLine {
  v: number; // format version
  t: number; // ms since epoch
  ev: string; // Claude Code hook event name
  s?: string; // session id
  prompt?: string;
  transcript?: string;
  tool?: string;
  id?: string; // tool_use_id, pairs PreToolUse with PostToolUse
  file?: string; // absolute path of the file the tool works on
  existed?: boolean; // PreToolUse of Write: did the file exist before?
  add?: number; // lines added (approximate)
  del?: number; // lines removed (approximate)
}

export type AgentEvent =
  | { kind: 'prompt'; ts: number; session: string; prompt: string; transcript?: string }
  | {
      kind: 'tool';
      phase: 'pre' | 'post';
      ts: number;
      session: string;
      tool: string;
      id?: string;
      /** Relative to the first folder, so ../api/x.ts in an added one. Undefined when the tool touches no file of the project. */
      path?: string;
      existed?: boolean;
      added: number;
      removed: number;
    }
  | { kind: 'stop'; ts: number; session: string };

/**
 * Turn one JSONL line into an event. Returns null for blank, broken or unknown lines,
 * because a half-written line or a future format must never break the map.
 */
export function parseEventLine(line: string, workspaceRoot: string, otherRoots: readonly string[] = []): AgentEvent | null {
  if (!line.trim()) return null;
  let raw: RawHookLine;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || typeof raw.t !== 'number') return null;
  const session = typeof raw.s === 'string' ? raw.s : '';

  switch (raw.ev) {
    case 'UserPromptSubmit':
      return {
        kind: 'prompt',
        ts: raw.t,
        session,
        prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
        transcript: raw.transcript,
      };
    case 'PreToolUse':
    case 'PostToolUse':
      if (typeof raw.tool !== 'string') return null;
      return {
        kind: 'tool',
        phase: raw.ev === 'PreToolUse' ? 'pre' : 'post',
        ts: raw.t,
        session,
        tool: raw.tool,
        id: raw.id,
        path: typeof raw.file === 'string' ? toProjectRelative(raw.file, workspaceRoot, otherRoots) : undefined,
        existed: raw.existed,
        added: num(raw.add),
        removed: num(raw.del),
      };
    case 'Stop':
      return { kind: 'stop', ts: raw.t, session };
    default:
      return null;
  }
}

function num(x: unknown): number {
  return typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0;
}

/**
 * Absolute path to workspace-relative with forward slashes.
 * Undefined if the file is outside the workspace (e.g. Claude reading ~/.claude/...).
 */
export function toWorkspaceRelative(absPath: string, workspaceRoot: string): string | undefined {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const file = norm(absPath);
  const root = norm(workspaceRoot);
  // Windows drive letters differ in case between tools ("c:" vs "C:").
  const same = (a: string, b: string) => (/^[a-zA-Z]:/.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (file.length <= root.length + 1 || !same(file.slice(0, root.length), root) || file[root.length] !== '/') {
    return undefined;
  }
  return file.slice(root.length + 1);
}

/**
 * Like toWorkspaceRelative, but a file in another folder of the map counts too, as "../api/server.ts".
 * Everything that takes a path relative to the first folder and joins the two then finds the right file.
 */
export function toProjectRelative(absPath: string, workspaceRoot: string, otherRoots: readonly string[]): string | undefined {
  const own = toWorkspaceRelative(absPath, workspaceRoot);
  if (own !== undefined) return own;
  const from = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '').split('/');
  for (const root of otherRoots) {
    const inside = toWorkspaceRelative(absPath, root);
    if (inside === undefined) continue;
    const to = root.replace(/\\/g, '/').replace(/\/+$/, '').split('/');
    if (from[0].toLowerCase() !== to[0].toLowerCase()) continue; // another drive: no relative path leads there
    let same = 1;
    while (same < from.length && same < to.length && from[same] === to[same]) same++;
    return [...from.slice(same).map(() => '..'), ...to.slice(same), inside].join('/');
  }
  return undefined;
}

/**
 * Split a freshly read chunk into complete lines. The last piece may be a line the
 * hook is still writing, so it is handed back as `rest` and prepended next time.
 */
export function splitLines(rest: string, chunk: string): { lines: string[]; rest: string } {
  const parts = (rest + chunk).split('\n');
  const tail = parts.pop() ?? '';
  return { lines: parts, rest: tail };
}
