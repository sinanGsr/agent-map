// The files Claude changed in the chat, until the user keeps or discards them.
// Discarding writes to the user's files, so the text "before" must be certain. We look at a file when Claude
// calls a tool, but may be too late (it is written already) or see an older state (an edit before it still runs).
// So nothing is believed before it fits the patch Claude Code reports. What does not fit is listed as `stuck`.
// No `vscode` here: files and messages come through ChangeHost, so this is unit-tested.
import type { ChangedFile, ChatToWebview } from '../shared/chat';
import { countChanges } from './textDiff';
import { isObject, objects, str, type Json } from './toolFacts';

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
export const TEXT_MAX = 1024 * 1024;

// --- the state of a file ---

export type FileState =
  | { kind: 'missing' }
  /** `text` still has its line ends and byte order mark; `bytes` is what gets written back. `runs`: a program or script that can be started. */
  | { kind: 'text'; bytes: Uint8Array; text: string; runs?: boolean }
  /** It exists, but we do not have its text. */
  | { kind: 'opaque'; why: string };

const MISSING: FileState = { kind: 'missing' };
export const TOO_LARGE: FileState = { kind: 'opaque', why: 'Larger than 1 MB.' };
export const UNREADABLE: FileState = { kind: 'opaque', why: 'The file cannot be read.' };
const UNKNOWN = 'It is not certain what was in this file before Claude changed it.';

export function stateOf(bytes: Uint8Array): FileState {
  if (bytes.length > TEXT_MAX) return TOO_LARGE;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.includes('\0')) return { kind: 'text', bytes, text };
  } catch {
    // Not UTF-8: decoding and encoding it would damage it.
  }
  return { kind: 'opaque', why: 'Not a plain text file.' };
}

function same(a: FileState, b: FileState): boolean {
  if (a.kind === 'text' && b.kind === 'text') return a === b || Buffer.compare(a.bytes, b.bytes) === 0;
  return a.kind === 'missing' && b.kind === 'missing';
}

/** Claude Code's texts have plain newlines and no byte order mark. */
const plain = (text: string): string => text.replace(/^\ufeff/, '').replace(/\r\n/g, '\n');
const plainOf = (s: FileState): string => (s.kind === 'text' ? plain(s.text) : '');

// --- patches ---

export interface Hunk {
  oldStart: number;
  newStart: number;
  lines: string[];
}
interface Line {
  text: string;
  /** Empty only for a last line without a newline. */
  eol: string;
}

/** Undefined when there is no patch, or one we do not understand completely. */
export function hunksOf(result: unknown): Hunk[] | undefined {
  const list = isObject(result) ? result.structuredPatch : undefined;
  const ok = (h: Json) => typeof h.oldStart === 'number' && typeof h.newStart === 'number' && Array.isArray(h.lines) && h.lines.every((l) => typeof l === 'string' && /^[ +\\-]/.test(l));
  const hunks = objects(list);
  return Array.isArray(list) && list.length && hunks.length === list.length && hunks.every(ok) ? (hunks as unknown as Hunk[]) : undefined;
}

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  for (let at = text.startsWith('\ufeff') ? 1 : 0; at < text.length; ) {
    const lf = text.indexOf('\n', at);
    const end = lf < 0 ? text.length : lf;
    const cr = lf > at && text[lf - 1] === '\r';
    lines.push({ text: text.slice(at, cr ? end - 1 : end), eol: lf < 0 ? '' : cr ? '\r\n' : '\n' });
    at = end + 1;
  }
  return lines;
}
const lines = (s: FileState): Line[] => (s.kind === 'text' ? linesOf(s.text) : []);
/** Claude Code writes every tab at the start of a line as two spaces in its patches. */
const shown = (text: string): string => (text[0] === '\t' ? text.replace(/^\t+/, (tabs) => '  '.repeat(tabs.length)) : text);
const equal = (a: Line[] | undefined, b: Line[]): boolean => !!a && a.length === b.length && a.every((l, i) => shown(l.text) === shown(b[i].text));

/** A line that only the patch still has: were those spaces, or tabs? Then it must not be written into a file. */
function hidesTabs(hunks: Hunk[], input: Json, now: FileState): boolean {
  if (!hunks.some((h) => h.lines.some((l) => l.startsWith('-  ')))) return false;
  const old = [input, ...objects(input.edits)].flatMap((e) => str(e.old_string) ?? []);
  return !old.length || [...old, now.kind === 'text' ? now.text : ''].some((t) => /^\ufeff?\t/m.test(t));
}

/** Undefined when the file mixes both kinds: then nobody knows which one a lost line had. */
function eolOf(all: Line[]): string | undefined {
  const crlf = all.some((l) => l.eol === '\r\n');
  return crlf && all.some((l) => l.eol === '\n') ? undefined : crlf ? '\r\n' : '\n';
}

/** Apply the patch, or take it back. Undefined when the lines it starts from are not there. */
function patch(from: Line[], hunks: Hunk[], back = false, eol = '\n'): Line[] | undefined {
  const gone = back ? '+' : '-';
  const out: Line[] = [];
  let at = 0;
  for (const h of hunks) {
    // Without any line to compare with, the text must have been empty: otherwise there would be context.
    const anchored = h.lines.some((l) => l[0] === ' ' || l[0] === gone);
    if (!anchored && from.length) return undefined;
    const start = anchored ? (back ? h.newStart : h.oldStart) - 1 : 0;
    if (start < at || start > from.length) return undefined;
    while (at < start) out.push(from[at++]);
    let sign = '';
    for (const l of h.lines) {
      if (l[0] === '\\') {
        // "\ No newline at end of file" is about the line above it.
        if (sign !== gone && out.length) out.push({ ...out.pop()!, eol: '' });
        continue;
      }
      sign = l[0];
      if (sign !== ' ' && sign !== gone) out.push({ text: l.slice(1), eol });
      else if (!from[at] || shown(from[at].text) !== shown(l.slice(1))) return undefined;
      else if (sign === ' ') out.push(from[at++]);
      else at++;
    }
  }
  return out.concat(from.slice(at));
}

/** The file before these edits (oldest first), from its text after them. */
function takenBack(now: FileState, edits: Hunk[][]): FileState | undefined {
  if (now.kind !== 'text') return undefined;
  const all = linesOf(now.text);
  const eol = eolOf(all);
  if (!eol) return undefined;
  let result: Line[] | undefined = all;
  for (const hunks of [...edits].reverse()) result = result && patch(result, hunks, true, eol);
  // Empty: was it an empty file, or none?
  if (!result?.length) return undefined;
  // The end of the file changed and has no newline, but the patch does not say who removed it.
  const marked = edits.flat().some((h) => h.lines.some((l) => l[0] === '\\'));
  if (all.at(-1)?.eol === '' && !marked && result.at(-1) !== all.at(-1)) return undefined;
  if (result.slice(0, -1).some((l) => !l.eol)) return undefined;
  // One line without an end is left: nothing tells which line ends the others had.
  if (!all.some((l) => l.eol) && result.some((l) => l.eol)) return undefined;
  return textState((now.text.startsWith('\ufeff') ? '\ufeff' : '') + result.map((l) => l.text + l.eol).join(''));
}

const textState = (text: string): FileState => stateOf(new TextEncoder().encode(text));

/** Claude Code's copy of the text, with the line ends and byte order mark the real file has. */
function likeFile(original: string, file: FileState): FileState | undefined {
  if (file.kind !== 'text' || !original) return undefined;
  const all = linesOf(file.text);
  const eol = eolOf(all);
  if (!original.includes('\r') && (!eol || (original.includes('\n') && !all.some((l) => l.eol)))) return undefined;
  const text = original.includes('\r') ? original : original.replace(/\n/g, eol!);
  return textState((file.text.startsWith('\ufeff') && !text.startsWith('\ufeff') ? '\ufeff' : '') + text);
}

// --- what was there before one edit ---

export interface ToolEnd {
  id: string;
  tool: string;
  ok: boolean;
  input: Json;
  /** Claude Code's structured result, when it is clear that it belongs to this tool. */
  result?: unknown;
  added: number;
  removed: number;
}

/** One of the texts we or Claude Code saw, if it fits. `seen`: since the tool was called, newest first. */
function beforeOf(e: ToolEnd, seen: FileState[], now: FileState): FileState | undefined {
  const r = isObject(e.result) ? e.result : {};
  if (e.tool === 'Write' && r.type === 'create') {
    const first = seen.at(-1);
    // It was there, only not readable for us. Taken for new, a discard would throw it away.
    if (first?.kind === 'opaque') return first;
    if (first?.kind !== 'text') return MISSING;
    if (!first.text) return first; // Claude Code calls it "create" for an empty file as well
    // We looked too late and saw Claude's own text. Another text contradicts "create".
    return plainOf(first) === plain(str(e.input.content) ?? '') ? MISSING : undefined;
  }
  if (seen[0]?.kind === 'opaque') return seen[0];

  const hunks = hunksOf(e.result);
  if (!hunks) return seen.find((s) => s.kind !== 'opaque' && !same(s, now) && couldBeBefore(e, s));

  const original = str(r.originalFile);
  if (original !== undefined && patch(linesOf(original), hunks)) {
    const known = seen.find((s) => s.kind !== 'opaque' && plainOf(s) === plain(original)) ?? likeFile(original, now);
    if (known) return known;
  }
  const after = lines(now);
  const fits = (s: FileState) => {
    if (same(s, now)) return false; // a patch changes something, if only the newline at the end
    const result = s.kind !== 'opaque' && patch(lines(s), hunks);
    // Among repeated lines a text can fit both as "before" and "after". Then only the exact result counts.
    return !!result && (equal(result, after) || !patch(lines(s), hunks, true));
  };
  return seen.find(fits);
}

/** Without a patch: does the tool call itself speak against this text? */
function couldBeBefore(e: ToolEnd, s: FileState): boolean {
  if (e.tool === 'NotebookEdit') return s.kind !== 'missing';
  const text = plainOf(s);
  if (e.tool === 'Write') return s.kind === 'missing' ? !(isObject(e.result) && e.result.type === 'update') : plain(str(e.input.content) ?? '') !== text;
  const edit = e.tool === 'MultiEdit' ? objects(e.input.edits)[0] : e.input;
  const old = plain(str(edit?.old_string) ?? '');
  const next = plain(str(edit?.new_string) ?? '');
  if (!old) return !text;
  return text.includes(old) && !(next.includes(old) && text.includes(next));
}

/** Is the file now exactly this text with Claude's edit in it, and nobody else's? */
function onlyClaude(e: ToolEnd, before: FileState, hunks: Hunk[] | undefined, now: FileState): boolean {
  if (before.kind === 'opaque' || now.kind !== 'text') return false;
  if (hunks) return equal(patch(lines(before), hunks), lines(now));
  if (e.tool === 'Write') return plain(str(e.input.content) ?? '') === plainOf(now);
  if (e.tool === 'NotebookEdit') return false; // the call does not tell what the file looks like after it
  let text = plainOf(before);
  for (const edit of e.tool === 'MultiEdit' ? objects(e.input.edits) : [e.input]) {
    const old = plain(str(edit.old_string) ?? '');
    const next = plain(str(edit.new_string) ?? '');
    if (old ? !text.includes(old) : text) return false;
    text = !old ? next : edit.replace_all === true ? text.split(old).join(next) : text.replace(old, () => next);
  }
  return text === plainOf(now);
}

// --- the list ---

export interface ChangeHost {
  /** Now, and at once: a moment later Claude may have written. */
  read(abs: string): FileState;
  /** In place, so that the permissions of the file stay. `runs`: it is gone, and could be started before. */
  write(abs: string, bytes: Uint8Array, runs: boolean): Promise<void>;
  trash(abs: string): Promise<void>;
  /** Open in the editor with changes that are not saved. */
  dirty(abs: string): boolean;
  busy(): boolean;
  /** These were changed after Claude. True: discard anyway. */
  confirm(names: string[]): Promise<boolean>;
  /** The absolute path of a path in Claude Code's messages. */
  resolve(path: string): string;
  name(abs: string): string;
  file(abs: string): string | undefined;
  notice(text: string): void;
  post(msg: ChatToWebview): void;
}

interface OpenTool {
  abs: string;
  order: number;
  /** Newest first. */
  seen: { state: FileState; at: number }[];
}

interface Pending {
  id: string;
  abs: string;
  /** Place in the list, also after an undo. */
  order: number;
  /** Undefined: not known for certain. */
  before: FileState | undefined;
  /** Before was worked out from the text after, or not found: the edits so far, to try again with the next one. */
  chain?: Hunk[][];
  /** What Claude left, and when we saw that. */
  left: FileState;
  at: number;
  /** Someone else changed the file as well. Then discarding needs a question. */
  others: boolean;
  /** `others` is only a suspicion: maybe it was the next edit of Claude. The edits so far, to find out. */
  unsure?: Hunk[][];
  /** The texts the counts are of. */
  counted?: [FileState | undefined, FileState];
  now: FileState;
  /** What Claude Code reported, for files we cannot compare. */
  reported: { added: number; removed: number };
  counts: { added: number; removed: number };
}

/** What a discard did, and how to take it back. */
export interface Discarded {
  names: string[];
  undo(): Promise<void>;
}

export class Changes {
  private readonly open = new Map<string, OpenTool>();
  /** By absolute path. */
  private readonly pending = new Map<string, Pending>();
  /** Counts everything that happens, to tell what came first. */
  private clock = 0;
  private showing: string | null = null;
  private lastPost = '[]';
  private discarding = false;
  /** `clock` when the user's last message went out: the state commands are compared with. */
  private base = 0;
  /** Kept or discarded since then. What the user settled on is the new "before" of a file. */
  private readonly settled = new Map<string, FileState>();

  constructor(private readonly host: ChangeHost) {}

  message(): ChatToWebview {
    return { type: 'chatChanges', files: this.list().map((p) => this.describe(p)) };
  }

  // --- what Claude does ---

  /** Claude calls a tool. The earliest moment we know its file. */
  start(id: string, tool: string, abs: string | undefined): void {
    if (!abs || !EDIT_TOOLS.has(tool)) return;
    const at = ++this.clock;
    this.open.set(id, { abs, order: at, seen: [{ state: this.host.read(abs), at }] });
  }

  /** It is about to run now. While the call was written, or the user was asked, the file may have changed. */
  ready(id: string): void {
    const t = this.open.get(id);
    if (!t) return;
    const state = this.host.read(t.abs);
    if (!same(state, t.seen[0].state)) t.seen.unshift({ state, at: ++this.clock });
  }

  end(e: ToolEnd): void {
    const t = this.open.get(e.id);
    this.open.delete(e.id);
    if (!t) return;
    // A hook may have sent the edit to another file. This one was not touched, so it is not ours to put back.
    const real = isObject(e.result) ? str(e.result.filePath) : undefined;
    if (real && this.host.resolve(real) !== t.abs) return;
    const now = this.host.read(t.abs);
    const states = t.seen.map((s) => s.state);
    const hunks = e.ok ? hunksOf(e.result) : undefined;
    // Stopped, but it may have been written. Only when the file is exactly what Claude wanted: a denied edit is not.
    const seen = e.ok ? beforeOf(e, states, now) : states.find((s) => !same(s, now) && onlyClaude(e, s, undefined, now));
    if (!e.ok && !seen) return;
    const rebuilt = hunks && !hidesTabs(hunks, e.input, now) ? hunks : undefined;
    const before = seen ?? (rebuilt && takenBack(now, [rebuilt]));
    let p = this.pending.get(t.abs);
    if (p) this.editedAgain(p, t, before, hunks, rebuilt, now);
    else {
      if (this.nothingChanged(e, before, now)) return;
      p = {
        id: `change-${t.order}`, abs: t.abs, order: t.order, before, left: now, at: 0, now,
        others: !!seen && !onlyClaude(e, seen, hunks, now),
        ...(seen || !rebuilt ? {} : { chain: [rebuilt] }),
        reported: { added: 0, removed: 0 }, counts: { added: 0, removed: 0 },
      };
      if (p.others && hunks) p.unsure = [hunks];
      this.pending.set(t.abs, p);
    }
    p.left = now;
    p.at = ++this.clock;
    p.reported = { added: p.reported.added + e.added, removed: p.reported.removed + e.removed };
    this.compare(p, now);
    this.postList();
    if (p.id === this.showing) this.postText(p);
  }

  /** The files were noted for commands just now (commandFiles.ts). */
  baseline(): void {
    this.base = this.clock;
    this.settled.clear();
  }

  /** A command changed this file. `before` is from the baseline. `others`: the user saved it as well since then. */
  command(abs: string, before: FileState | undefined, others: boolean): void {
    for (const t of this.open.values()) if (t.abs === abs) return; // an edit is running; we look again after the turn
    const now = this.host.read(abs);
    const from = this.settled.get(abs) ?? before;
    let p = this.pending.get(abs);
    if (!p) {
      if (from && same(from, now)) return;
      const order = ++this.clock;
      p = { id: `change-${order}`, abs, order, before: from, left: now, at: 0, now, others: false, reported: { added: 0, removed: 0 }, counts: { added: 0, removed: 0 } };
      this.pending.set(abs, p);
    } else if (from && p.order > this.base) {
      // Listed by an edit that came after the command: the text before both is the one to go back to.
      p.before = from;
      p.chain = undefined;
    }
    if (others) p.others = true;
    p.left = now;
    p.at = ++this.clock;
    this.compare(p, now);
    this.postList();
    if (p.id === this.showing) this.postText(p);
  }

  turnEnd(): void {
    for (const p of this.list()) {
      p.chain = p.unsure = undefined;
      this.compare(p, this.host.read(p.abs)); // commands and the user change files as well
      if (p.id === this.showing) this.postText(p);
    }
    this.postList();
  }

  private nothingChanged(e: ToolEnd, before: FileState | undefined, now: FileState): boolean {
    if (before) return same(before, now);
    const original = isObject(e.result) ? str(e.result.originalFile) : undefined;
    return original !== undefined && now.kind === 'text' && plain(original) === plainOf(now);
  }

  /** The first "before" stays. This only checks whether it still holds, and whether someone else was at work. */
  private editedAgain(p: Pending, t: OpenTool, before: FileState | undefined, hunks: Hunk[] | undefined, rebuilt: Hunk[] | undefined, now: FileState): void {
    const next = hunks && patch(lines(p.left), hunks);
    if (!same(p.left, now) && !equal(next, lines(now)) && !(before && same(before, p.left))) {
      p.others = true;
      p.unsure = undefined;
    }
    if (p.unsure) {
      // Two edits right after each other: together they explain the text, so nobody else was at work.
      p.unsure = hunks && [...p.unsure, hunks];
      const all = p.unsure?.reduce<Line[] | undefined>((text, h) => text && patch(text, h), lines(p.before ?? MISSING));
      if (p.before && equal(all, lines(now))) {
        p.others = false;
        p.unsure = undefined;
      }
    }

    if (p.chain) {
      // When the first result came, the next edit may have been in the file already. All of them together are exact.
      p.chain = rebuilt && [...p.chain, rebuilt];
      const exact = p.chain && takenBack(now, p.chain);
      if (exact) p.before = exact;
      else if (hunks ? !next : same(p.left, now)) p.before = undefined;
    }
    // Results can come in another order than the edits: this one was before the one we know.
    if (t.order < p.order && before && p.before && hunks && equal(patch(lines(before), hunks), lines(p.before))) p.before = before;
    else if (t.order < p.order && !before && !p.chain) p.before = undefined; // we know only the text in between
  }

  /** Update the counts, or drop the file when it is again what it was. */
  private compare(p: Pending, now: FileState): void {
    if (p.before && same(p.before, now)) {
      this.pending.delete(p.abs);
      return;
    }
    // Comparing long texts takes time, and at the end of a turn most files are as they were.
    if (p.counted && p.counted[0] === p.before && p.before && same(p.counted[1], now)) return;
    p.counted = [p.before, now];
    p.now = now;
    const known = p.before && p.before.kind !== 'opaque' && now.kind !== 'opaque';
    p.counts = known ? countChanges(plainOf(p.before!), plainOf(now)) : p.reported;
  }

  // --- what the user does ---

  show(id: string | null): void {
    this.showing = id;
    const p = this.list().find((x) => x.id === id);
    if (!p) return;
    this.compare(p, this.host.read(p.abs));
    this.postList();
    this.postText(p);
  }

  keep(ids: string[]): void {
    for (const p of this.chosen(ids)) this.drop(p);
    this.postList();
  }

  /** Undefined: nothing was discarded. The reasons went out as notices. */
  async discard(ids: string[]): Promise<Discarded | undefined> {
    if (this.discarding) return undefined; // a second click
    this.discarding = true;
    try {
      return await this.discardNow(ids);
    } finally {
      this.discarding = false;
      this.postList();
    }
  }

  private async discardNow(ids: string[]): Promise<Discarded | undefined> {
    if (this.refuseBusy()) return undefined;
    const files: { p: Pending; before: Exclude<FileState, { kind: 'opaque' }>; had: FileState }[] = [];
    for (const p of this.chosen(ids)) {
      const had = this.host.read(p.abs);
      this.compare(p, had);
      if (!this.pending.has(p.abs)) continue; // it is already as it was
      const stuck = this.stuck(p);
      if (stuck || !p.before || p.before.kind === 'opaque') this.host.notice(`${this.host.name(p.abs)} was not discarded. ${stuck ?? UNKNOWN}`);
      else if (!this.refuseDirty(p.abs)) files.push({ p, before: p.before, had });
    }
    const changed = files.filter(({ p, had }) => p.others || !same(p.left, had));
    if (changed.length && !(await this.host.confirm(changed.map(({ p }) => this.host.name(p.abs))))) return undefined;

    const done: typeof files = [];
    for (const f of files) {
      if (this.refuseBusy()) break;
      // The question may have been open for a while.
      if (this.refuseDirty(f.p.abs)) continue;
      if (await this.put(f.p.abs, f.had, f.before)) {
        this.drop(f.p, f.before);
        done.push(f);
      }
    }
    if (!done.length) return undefined;
    return { names: done.map(({ p }) => this.host.name(p.abs)), undo: () => this.undo(done) };
  }

  private async undo(files: { p: Pending; before: FileState; had: FileState }[]): Promise<void> {
    for (const { p, before, had } of files) {
      if (this.refuseBusy()) break;
      if (this.refuseDirty(p.abs)) continue;
      if (this.pending.has(p.abs)) this.host.notice(`${this.host.name(p.abs)} was not changed: Claude has worked on it again.`);
      else if (await this.put(p.abs, before, had)) {
        this.pending.set(p.abs, p);
        this.compare(p, had);
        if (p.id === this.showing) this.postText(p);
      }
    }
    this.postList();
  }

  /** The only place that changes a file, and only while it still is what we think it is. */
  private async put(abs: string, expected: FileState, next: FileState): Promise<boolean> {
    const name = this.host.name(abs);
    if (!same(this.host.read(abs), expected)) {
      this.host.notice(`${name} was not changed: it has been edited in the meantime.`);
      return false;
    }
    try {
      if (next.kind === 'text') await this.host.write(abs, next.bytes, expected.kind === 'missing' && !!next.runs);
      else if (next.kind === 'missing') await this.host.trash(abs);
      else return false;
      return true;
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      this.host.notice(next.kind === 'text' ? `${name} could not be written. ${why}` : `${name} could not be moved to the trash, so it was not deleted. ${why}`);
      return false;
    }
  }

  private refuseBusy(): boolean {
    const busy = this.host.busy() || this.open.size > 0; // a subagent in the background edits outside of a turn
    if (busy) this.host.notice('Claude is still working. Wait until it is done, or stop it, before you discard or restore changes.');
    return busy;
  }

  private refuseDirty(abs: string): boolean {
    const dirty = this.host.dirty(abs);
    if (dirty) this.host.notice(`${this.host.name(abs)} has changes that are not saved. Save or undo your own changes first.`);
    return dirty;
  }

  /** Forget a file. `state`: what it has now and starts again from. An edit that is running must not take a state from before that as its "before". */
  private drop(p: Pending, state = p.left): void {
    this.pending.delete(p.abs);
    this.settled.set(p.abs, state);
    for (const t of this.open.values()) {
      if (t.abs === p.abs) t.seen = [...t.seen.filter((s) => s.at > p.at), { state, at: p.at }];
    }
  }

  // --- to the webview ---

  private list(): Pending[] {
    return [...this.pending.values()].sort((a, b) => a.order - b.order);
  }

  private chosen(ids: string[]): Pending[] {
    return this.list().filter((p) => ids.includes(p.id));
  }

  private stuck(p: Pending): string | undefined {
    if (!p.before) return UNKNOWN;
    return p.before.kind === 'opaque' ? p.before.why : p.now.kind === 'opaque' ? p.now.why : undefined;
  }

  private describe(p: Pending): ChangedFile {
    const file = this.host.file(p.abs);
    const stuck = this.stuck(p);
    return {
      id: p.id, name: this.host.name(p.abs), ...(file ? { file } : {}),
      state: p.now.kind === 'missing' ? 'deleted' : p.before?.kind === 'missing' ? 'created' : 'edited', ...p.counts, ...(stuck ? { stuck } : {}),
    };
  }

  private postList(): void {
    const msg = this.message();
    const key = JSON.stringify(msg.type === 'chatChanges' && msg.files);
    if (key === this.lastPost) return;
    this.lastPost = key;
    this.host.post(msg);
  }

  /** Plain newlines, so that the review does not show line ends as changes. */
  private postText(p: Pending): void {
    const note = this.stuck(p);
    const text = (s: FileState | undefined) => (s?.kind === 'text' ? plainOf(s) : null);
    this.host.post({ type: 'chatChangeText', text: note ? { id: p.id, before: null, after: null, note } : { id: p.id, before: text(p.before), after: text(p.now) } });
  }
}
