// Follows the files in which Claude Code keeps the sessions of this project, like `tail -f`. Only reads them.
// A file watcher wakes us, so nothing runs while Claude does nothing.
import { open, readdir, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import * as vscode from 'vscode';
import { folderOf } from '../chat/history';
import { AT_ONCE } from '../flow/disk';
import { mapLimit } from '../flow/walk';
import { splitLines, type AgentEvent } from '../model/events';
import { inSlices } from '../model/slices';
import { TranscriptReader, type TranscriptEnv } from '../model/transcript';

/** At the start: the end of the newest sessions is enough for the recent prompts, and bounds the cost. */
const FIRST_SESSIONS = 5;
const FIRST_BYTES = 2 * 1024 * 1024;
/** Lines come in bursts. Shorter than the wait in AgentService that lets a tool explain a changed file. */
const SETTLE_MS = 150;

interface Tail {
  offset: number;
  rest: string;
  decoder: StringDecoder;
  reader: TranscriptReader;
  /** Time of the newest event reported, or passed over at the start. */
  seen: number;
}

export class TranscriptFollower implements vscode.Disposable {
  private readonly dir: string;
  private readonly tails = new Map<string, Tail>();
  private readonly watcher: vscode.FileSystemWatcher;
  private readonly changed = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Reads never overlap. */
  private work: Promise<void>;
  private disposed = false;

  constructor(
    /** The real path of the folder Claude Code runs in. */
    home: string,
    private readonly env: TranscriptEnv,
    /** Sessions somebody else reports: the chat next to the map knows its own steps. */
    private readonly skip: (session: string) => boolean,
    private readonly onEvents: (events: AgentEvent[]) => void,
    /** false: only what happens from now on. */
    history: boolean,
  ) {
    this.dir = folderOf(home);
    // Does not need the folder to exist: it appears with the first session.
    this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(this.dir), '*.jsonl'));
    const poke = (uri: vscode.Uri) => {
      this.changed.add(path.basename(uri.fsPath));
      this.timer ??= setTimeout(() => {
        this.timer = undefined;
        const names = [...this.changed];
        this.changed.clear();
        this.queue(async () => {
          for (const n of names) this.report(await this.read(n).catch(() => [])); // one bad file must not cost the others
        });
      }, SETTLE_MS);
    };
    this.watcher.onDidCreate(poke);
    this.watcher.onDidChange(poke);
    this.work = Promise.resolve();
    this.queue(() => this.first(history));
  }

  private queue(run: () => Promise<void>): void {
    this.work = this.work.then(run).catch(() => undefined); // an unreadable file just means "no events"
  }

  private report(events: AgentEvent[]): void {
    if (events.length && !this.disposed) this.onEvents(events);
  }

  private async first(history: boolean): Promise<void> {
    const names = (await readdir(this.dir).catch(() => [])).filter((n) => n.endsWith('.jsonl'));
    const files = (await mapLimit(names, AT_ONCE, async (name) => ({ name, info: await stat(path.join(this.dir, name)).catch(() => undefined) })))
      .flatMap(({ name, info }) => (info ? [{ name, size: info.size, at: info.mtimeMs }] : []))
      .sort((a, b) => b.at - a.at);
    const events: AgentEvent[] = [];
    for (const [i, f] of files.entries()) {
      const wanted = history && i < FIRST_SESSIONS;
      // Also for the others: when one is continued, only its new part counts.
      this.tails.set(f.name, this.tail(f.name, wanted ? Math.max(0, f.size - FIRST_BYTES) : f.size, wanted ? 0 : f.at));
      if (wanted) events.push(...(await this.read(f.name).catch(() => [])));
    }
    // The newest prompt is the one shown, whichever session it was in.
    this.report(events.sort((a, b) => a.ts - b.ts));
  }

  /** Starting inside a file means starting inside a line. That piece does not parse, so it is skipped by itself. */
  private tail(name: string, offset: number, seen = 0): Tail {
    return { offset, seen, rest: '', decoder: new StringDecoder('utf8'), reader: new TranscriptReader(name.slice(0, -'.jsonl'.length), this.env) };
  }

  private async read(name: string): Promise<AgentEvent[]> {
    let t = this.tails.get(name);
    if (!t) this.tails.set(name, (t = this.tail(name, 0)));
    const file = await open(path.join(this.dir, name), 'r');
    try {
      const { size } = await file.stat();
      // Shorter: the end was taken back, or the file was written anew. Most of it is known, so only what is newer counts.
      const again = size < t.offset;
      if (again) this.tails.set(name, (t = this.tail(name, 0, t.seen)));
      if (size - t.offset > 2 * FIRST_BYTES) this.tails.set(name, (t = this.tail(name, size - FIRST_BYTES, t.seen)));
      if (size === t.offset) return [];
      const buf = Buffer.alloc(size - t.offset);
      const { bytesRead } = await file.read(buf, 0, buf.length, t.offset);
      t.offset += bytesRead;
      const { lines, rest } = splitLines(t.rest, t.decoder.write(buf.subarray(0, bytesRead)));
      t.rest = rest;
      const { reader, seen } = t;
      const events: AgentEvent[] = [];
      if (this.skip(name.slice(0, -'.jsonl'.length))) return events;
      // Whole files and screenshots are in these lines: megabytes to parse at the start.
      await inSlices(lines, (l) => events.push(...reader.line(l)), () => this.disposed);
      for (const e of events) t.seen = Math.max(t.seen, e.ts);
      return again ? events.filter((e) => e.ts > seen) : events;
    } finally {
      await file.close();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.watcher.dispose();
  }
}
