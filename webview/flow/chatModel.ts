// The chat's small calculations, without DOM so they can be tested.
import type { ChatCommand, ChatInfo, ChatMode, ChatModel, ChatQuestion, ChatStatus } from '../../src/shared/chat';

export const MODES: { mode: ChatMode; name: string; hint: string }[] = [
  { mode: 'auto', name: 'Auto mode', hint: 'Claude works without asking each time; risky steps are checked' },
  { mode: 'settings', name: 'My permissions', hint: 'Your Claude Code settings decide what needs your OK' },
  { mode: 'ask', name: 'Ask before edits', hint: 'You approve each change first' },
  { mode: 'acceptEdits', name: 'Edit automatically', hint: 'Files are changed without asking' },
  { mode: 'plan', name: 'Plan mode', hint: 'Claude makes a plan and changes nothing' },
];

// ---------- model ----------

export const EFFORT_NAMES: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
export const effortName = (e: string) => EFFORT_NAMES[e] ?? e;

/** The model in use: the chosen one, else the one Claude Code reports. */
export function modelInUse(info: ChatInfo | null, s: ChatStatus): ChatModel | undefined {
  if (s.model) return info?.models.find((m) => m.value === s.model);
  const same = info?.models.filter((m) => m.id === s.applied?.model) ?? [];
  // "Default (recommended)" says less than the name of the model behind it.
  return same.find((m) => m.value !== 'default') ?? same[0];
}

/** "Opus" alone does not say which one. Claude Code's description begins with it: "Opus 5.6 · For complex work". */
export function modelName(m: ChatModel): { name: string; hint: string } {
  const [first, ...rest] = m.hint.split(' · ');
  return rest.length && /^[\w ]+ \d[\w. ]*$/.test(first) ? { name: first, hint: rest.join(' · ') } : { name: m.name, hint: m.hint };
}

const inUseName = (m: ChatModel | undefined) => m && modelName(m).name;
export const modelLabel = (info: ChatInfo | null, s: ChatStatus) => inUseName(modelInUse(info, s)) ?? (s.model || s.applied?.model || 'Choose model');

/** Empty when the model has no effort levels, or nothing is known yet. */
export function effortLabel(info: ChatInfo | null, s: ChatStatus): string {
  const m = modelInUse(info, s);
  return m?.efforts.length ? effortName(s.effort || s.applied?.effort || 'Effort') : '';
}

// ---------- "/" and "@" ----------

export interface Trigger {
  kind: '/' | '@';
  query: string;
  /** The part of the text to replace. */
  from: number;
  to: number;
}

/** Commands only count at the very start, as in Claude Code; files after any space. */
export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const command = /^\/([^\s]*)$/.exec(before);
  if (command) return { kind: '/', query: command[1], from: 0, to: caret };
  const file = /(?:^|\s)@([^\s@"]*)$/.exec(before);
  return file ? { kind: '@', query: file[1], from: caret - file[1].length - 1, to: caret } : null;
}

export function searchCommands(commands: ChatCommand[], query: string): ChatCommand[] {
  const q = query.toLowerCase();
  const rank = (c: ChatCommand) => (c.name.toLowerCase().startsWith(q) ? 0 : c.name.toLowerCase().includes(q) ? 1 : 2);
  return commands.map((c) => ({ c, r: rank(c) })).filter((x) => x.r < 2).sort((a, b) => a.r - b.r).map((x) => x.c);
}

/** "5 min ago" */
export function ago(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

// ---------- width ----------

/** Part of the window. The map is what this is about, so it keeps the most. */
const DEFAULT_PART = 0.28;
const MAX_PART = 0.5;
/** Narrower than this, the buttons of the text box no longer fit. */
const MIN_WIDTH = 280;

/** `part`: what the user dragged it to. A part, not pixels, so that it fits any window. */
export function chatWidth(part: number | undefined, windowWidth: number): number {
  return Math.round(Math.max(MIN_WIDTH, Math.min((part ?? DEFAULT_PART) * windowWidth, windowWidth * MAX_PART)));
}

/** Dragged to the edge: the user wants it gone. */
export const folds = (width: number) => width < MIN_WIDTH / 2;

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

// ---------- questions ----------

export interface Pick {
  labels: string[];
  /** Text of the "Other" field, when that is chosen. */
  other?: string;
}

/** The answers in the form Claude Code expects, or null while a question is still open. */
export function answersOf(questions: ChatQuestion[], picks: Pick[]): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [i, q] of questions.entries()) {
    const { labels, other } = picks[i];
    // "Other" chosen but left empty is not an answer yet.
    if (other !== undefined && !other.trim()) return null;
    const all = other === undefined ? labels : [...labels, other.trim()];
    if (!all.length) return null;
    out[q.question] = all.join(', ');
  }
  return out;
}

// ---------- before / after ----------

export interface DiffLine {
  sign: ' ' | '+' | '-';
  text: string;
}

/** Comparing every line with every line is only worth it for small changes. */
const MAX_CELLS = 40_000;
const CONTEXT = 2;

/** Line diff, with the unchanged lines far from a change left out. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  let end = 0;
  while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;

  const same = (lines: string[]) => lines.map((text): DiffLine => ({ sign: ' ', text }));
  return [
    ...same(a.slice(Math.max(0, top - CONTEXT), top)),
    ...middle(a.slice(top, a.length - end), b.slice(top, b.length - end)),
    ...same(a.slice(a.length - end, a.length - end + CONTEXT)),
  ];
}

function middle(a: string[], b: string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  if (n * m > MAX_CELLS) return [...a.map((text): DiffLine => ({ sign: '-', text })), ...b.map((text): DiffLine => ({ sign: '+', text }))];
  // len[i][j]: longest common part of a from i and b from j.
  const len = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      out.push({ sign: ' ', text: a[i++] });
      j++;
    } else if (i < n && (j === m || len[i + 1][j] >= len[i][j + 1])) out.push({ sign: '-', text: a[i++] });
    else out.push({ sign: '+', text: b[j++] });
  }
  return out;
}
