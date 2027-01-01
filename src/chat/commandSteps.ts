// Commands such as `sed` do not say what they change. Once commandFiles.ts has found the files, this makes the same
// cursor steps of them that an edit tool gives, so the map shows both alike. Pure, unit-tested.
import type { AgentStep } from '../shared/chat';
import type { FileState } from './changes';
import { diffRows, type DiffRow } from './textDiff';

export interface Command {
  from: number;
  /** Infinity: it still runs. */
  to: number;
  /** The agent that runs it. Missing: Claude itself. */
  agent?: string;
  text: string;
}
export interface Written {
  abs: string;
  before: FileState | undefined;
  now: FileState;
  /** When it was last written. Undefined: it is gone. */
  at?: number;
}

/** Places in one file. More of them say nothing new: the whole file is being worked on. */
const MAX_PLACES = 4;
/** Files of one look. Beyond that it is a generator, and the cursor would be busy for minutes. */
const MAX_FILES = 24;
const TEXT_MAX = 2000;
const MARGIN_MS = 20;

export class CommandSteps {
  /** The text the map has seen last, by absolute path. null: no such file. */
  private readonly seen = new Map<string, string | null>();
  private count = 0;

  constructor(private readonly fileKey: (abs: string) => string | undefined) {}

  /** A new message: everything is compared with the state of now. */
  reset(): void {
    this.seen.clear();
  }

  /** An edit tool changed this file and has shown it already. */
  shown(abs: string, now: FileState): void {
    const text = textOf(now);
    if (text !== undefined) this.seen.set(abs, text);
  }

  take(files: Written[], commands: Command[]): AgentStep[] {
    const steps: AgentStep[] = [];
    let room = MAX_FILES;
    for (const f of files) {
      const file = this.fileKey(f.abs);
      const old = this.seen.has(f.abs) ? this.seen.get(f.abs) : textOf(f.before);
      const now = textOf(f.now);
      if (!file || old === undefined || now === undefined || old === now) continue;
      this.seen.set(f.abs, now);
      if (--room < 0) continue;
      const agent = whose(f, commands);
      for (const place of placesOf(old ?? '', now ?? '')) {
        const step = { id: `cmd-${++this.count}`, ...(agent ? { agent } : {}), action: old === null ? ('create' as const) : ('edit' as const), file, line: place.line };
        steps.push({ ...step, phase: 'start', before: place.before.slice(0, TEXT_MAX), after: place.after.slice(0, TEXT_MAX) });
        steps.push({ ...step, phase: 'end', added: place.added, removed: place.removed, ok: true });
      }
    }
    return steps;
  }
}

/** Undefined: not a text we know. */
function textOf(s: FileState | undefined): string | null | undefined {
  return s?.kind === 'text' ? s.text : s?.kind === 'missing' ? null : undefined;
}

/** When several agents run commands at once, only a command that names the file tells who it was. */
function whose(f: Written, commands: Command[]): string | undefined {
  const then = commands.filter((c) => f.at === undefined || (f.at >= c.from - MARGIN_MS && f.at <= c.to + MARGIN_MS));
  const only = (list: Command[]) => (new Set(list.map((c) => c.agent)).size === 1 ? list[0].agent : undefined);
  const name = f.abs.split(/[\\/]/).at(-1)!;
  const naming = then.filter((c) => c.text.includes(name));
  return only(naming.length ? naming : then);
}

interface Place {
  line: number;
  before: string;
  after: string;
  added: number;
  removed: number;
}

/** Separate places in a file are separate steps, because they may be separate routes. */
export function placesOf(before: string, after: string): Place[] {
  const places: DiffRow[][] = [];
  let gap = true;
  let line = 1;
  const lines: number[] = [];
  for (const row of diffRows(before, after)) {
    if (row.sign === ' ') {
      gap = true;
      line = row.now! + 1;
      continue;
    }
    if (gap) {
      places.push([]);
      lines.push(line);
    }
    gap = false;
    places.at(-1)!.push(row);
    if (row.now) line = row.now + 1;
  }
  const text = (rows: DiffRow[], sign: string) => rows.filter((r) => r.sign === sign).map((r) => r.text);
  return places.slice(0, MAX_PLACES).map((rows, i) => {
    const [gone, come] = [text(rows, '-'), text(rows, '+')];
    return { line: lines[i], before: gone.join('\n'), after: come.join('\n'), added: come.length, removed: gone.length };
  });
}
