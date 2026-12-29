// What one Claude Code tool call means for the chat and the cursor: which file, what kind of work,
// what text changes. Pure: disk access goes through ToolEnv, so it is unit-tested.
import type { AgentStep, ChatQuestion } from '../shared/chat';

/** What the pure code needs to know about this computer. */
export interface ToolEnv {
  /** The path a tool names (absolute, or relative to Claude's folder) -> absolute path. */
  resolve(path: string): string;
  /** File key of the map, or undefined for files that are not on it. */
  fileKey(abs: string): string | undefined;
  /** For display: relative inside the project, "~/…" elsewhere. */
  shortPath(abs: string): string;
  exists(abs: string): boolean;
  /** Undefined when missing, unreadable or too large to be worth reading. */
  read(abs: string): string | undefined;
}

export type Json = Record<string, unknown>;

export const isObject = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);
export const str = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);
export const objects = (x: unknown): Json[] => (Array.isArray(x) ? x.filter(isObject) : []);

const DETAIL_MAX = 200;
/** Enough of the text to find the changed button or field; the cursor does not need more. */
const STEP_TEXT_MAX = 2000;
/** What the user is asked to allow. Generous, because nobody should allow what they cannot see. */
const REVIEW_MAX = 20_000;

/** Tools that only organize Claude's own work. The questions and the plan get a permission entry instead. */
const SILENT = new Set(['ToolSearch', 'TodoWrite', 'AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode']);
export const isSilent = (tool: string): boolean => SILENT.has(tool);

export function filePathOf(input: Json): string | undefined {
  return str(input.file_path) ?? str(input.notebook_path);
}

/** `existed`: only matters for Write. Unknown means "edit", as in the change sets. */
export function actionOf(tool: string, existed: boolean | undefined): AgentStep['action'] {
  switch (tool) {
    case 'Read':
      return 'read';
    case 'Grep':
    case 'Glob':
    case 'WebSearch':
    case 'WebFetch':
      return 'search';
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return 'edit';
    case 'Write':
      return existed === false ? 'create' : 'edit';
    default:
      return 'run';
  }
}

export function detailOf(input: Json, env: ToolEnv): string {
  const file = filePathOf(input);
  if (file) return env.shortPath(env.resolve(file));
  const known = ['command', 'pattern', 'url', 'query', 'description', 'skill'].map((k) => str(input[k])).find(Boolean);
  const text = known ?? Object.values(input).find((v): v is string => typeof v === 'string') ?? '';
  const flat = text.slice(0, DETAIL_MAX * 4).replace(/\s+/g, ' ').trim();
  return flat.length > DETAIL_MAX ? flat.slice(0, DETAIL_MAX - 1) + '…' : flat;
}

/** The text before and after, as the tool call describes it. A new file has no `before`. */
export function changeOf(tool: string, input: Json): { before: string; after: string } | undefined {
  switch (tool) {
    case 'Edit':
      return { before: str(input.old_string) ?? '', after: str(input.new_string) ?? '' };
    case 'MultiEdit': {
      const edits = objects(input.edits);
      const join = (key: string) => edits.map((e) => str(e[key]) ?? '').join('\n');
      return { before: join('old_string'), after: join('new_string') };
    }
    case 'Write':
      return { before: '', after: str(input.content) ?? '' };
    case 'NotebookEdit':
      return { before: '', after: str(input.new_source) ?? '' };
    default:
      return undefined;
  }
}

/** The part of a start step that needs the complete tool call. */
export function changeFacts(tool: string, input: Json, abs: string, env: ToolEnv): Pick<AgentStep, 'before' | 'after' | 'line'> {
  const change = changeOf(tool, input);
  if (!change) return {};
  const first = tool === 'MultiEdit' ? objects(input.edits)[0] : input;
  const line = first && lineOf(env.read(abs), str(first.old_string), str(first.new_string));
  return {
    before: change.before.slice(0, STEP_TEXT_MAX),
    after: change.after.slice(0, STEP_TEXT_MAX),
    ...(line ? { line } : {}),
  };
}

/** Claude Code may already have written the file when we look, so the new text counts as well. */
function lineOf(text: string | undefined, before: string | undefined, after: string | undefined): number | undefined {
  if (!text) return undefined;
  for (const part of [before, after]) {
    const at = part ? text.indexOf(part) : -1;
    if (at >= 0) return countLines(text.slice(0, at + 1).replace(/\n$/, ''));
  }
  return undefined;
}

function countLines(text: string): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/** Lines of a text; a newline at the end does not start another one. */
const linesIn = (text: string): number => (text ? countLines(text.replace(/\n$/, '')) : 0);

/** What really changed, from the result of the tool. */
export function resultFacts(tool: string, input: Json, result: unknown): { added: number; removed: number; line?: number; created?: boolean } {
  const r = isObject(result) ? result : {};
  const kind = str(r.type);
  const created = tool === 'Write' && kind ? kind === 'create' : undefined;
  let added = 0;
  let removed = 0;
  let line: number | undefined;
  const hunks = objects(r.structuredPatch);
  for (const hunk of hunks) {
    let at = typeof hunk.newStart === 'number' ? hunk.newStart : 1;
    for (const l of Array.isArray(hunk.lines) ? hunk.lines : []) {
      const sign = typeof l === 'string' ? l[0] : '';
      if (sign === '+' || sign === '-') line ??= Math.max(1, at);
      if (sign === '+') added++;
      if (sign === '-') removed++;
      if (sign === '+' || sign === ' ') at++;
    }
  }
  if (!hunks.length) {
    // A new file and notebooks have no patch.
    const change = changeOf(tool, input);
    if (change) [added, removed] = [linesIn(change.after), linesIn(change.before)];
  }
  return { added, removed, ...(line ? { line } : {}), ...(created === undefined ? {} : { created }) };
}

/** What the user must see before allowing a tool. `notes`: what the diff or the command does not show by itself. */
export function reviewOf(tool: string, input: Json, abs: string | undefined, env: ToolEnv): { diff?: { before: string; after: string }; command?: string; notes?: string[] } {
  const change = changeOf(tool, input);
  const notes = notesOf(tool, input, abs, env);
  const extra = notes.length ? { notes } : {};
  if (change) {
    // Overwriting a file: show what gets lost.
    const before = tool === 'Write' && abs ? (env.read(abs) ?? '') : change.before;
    return { diff: { before: clipVisibly(before), after: clipVisibly(change.after) }, ...extra };
  }
  // Only for these is one field the whole story. Another tool may have more next to its "command".
  const text = tool === 'Bash' ? str(input.command) : tool === 'ExitPlanMode' ? str(input.plan) : undefined;
  if (text) return { command: clipVisibly(text), ...extra };
  // Reading and searching is fully described by the detail line. Anything else, e.g. an MCP tool: all of it.
  if (actionOf(tool, true) !== 'run' || !Object.keys(input).length) return {};
  return { command: clipVisibly(JSON.stringify(input, null, 2)) };
}

function notesOf(tool: string, input: Json, abs: string | undefined, env: ToolEnv): string[] {
  switch (tool) {
    case 'Edit': {
      if (input.replace_all !== true) return [];
      const old = str(input.old_string);
      const n = old && abs ? (env.read(abs)?.split(old).length ?? 1) - 1 : 0;
      return [n > 0 ? `Replaces every place with this text in the file: ${n}.` : 'Replaces every place with this text in the file.'];
    }
    case 'MultiEdit': {
      const edits = objects(input.edits);
      const all = edits.filter((e) => e.replace_all === true).length;
      return all ? [`${all} of these ${edits.length} edits replace every place with their text in the file.`] : [];
    }
    case 'Write':
      return abs && env.exists(abs) && env.read(abs) === undefined
        ? ['This file already exists and will be replaced. Its present content is not shown, because it is too large or cannot be read.']
        : [];
    case 'NotebookEdit': {
      const mode = str(input.edit_mode) ?? 'replace';
      const cell = str(input.cell_id);
      const name = cell ? `the notebook cell "${cell}"` : 'a notebook cell';
      if (mode === 'insert') return [];
      return [mode === 'delete' ? `Deletes ${name}. Its content is not shown here.` : `Replaces ${name}. Its present content is not shown here.`];
    }
    case 'Bash':
      return [
        ...(input.dangerouslyDisableSandbox === true ? ["Runs outside Claude Code's sandbox."] : []),
        ...(input.run_in_background === true ? ['Keeps running in the background.'] : []),
      ];
    default:
      return [];
  }
}

function clipVisibly(text: string): string {
  return text.length <= REVIEW_MAX ? text : `${text.slice(0, REVIEW_MAX)}\n… (${text.length - REVIEW_MAX} more characters, not shown)`;
}

export function questionsOf(input: Json): ChatQuestion[] {
  return objects(input.questions).flatMap((q) => {
    const question = str(q.question);
    if (!question) return [];
    const options = objects(q.options).flatMap((o) => {
      const label = str(o.label);
      return label ? [{ label, description: str(o.description) }] : [];
    });
    return [{ question, header: str(q.header), multiSelect: q.multiSelect === true, options }];
  });
}
