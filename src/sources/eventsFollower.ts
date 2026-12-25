// Follows `.claude/agent-map/events.jsonl` like `tail -f`, but event-driven:
// a FileSystemWatcher wakes us when the hook appends, and we read only the new bytes.
// Nothing runs while no events arrive.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import * as vscode from 'vscode';
import { AGENT_MAP_DIR } from '../model/exclude';
import { splitLines } from '../model/events';

/** On startup read only the end of the log: enough for the recent change sets, bounded in cost. */
const INITIAL_TAIL_BYTES = 4 * 1024 * 1024;

export class EventsFollower implements vscode.Disposable {
  readonly file: string;
  private offset = 0;
  private ino: number | undefined;
  private rest = '';
  private decoder = new StringDecoder('utf8');
  private first = true;
  private reading = false;
  private again = false;
  private readonly watcher: vscode.FileSystemWatcher;

  constructor(
    folder: vscode.WorkspaceFolder,
    private readonly onLines: (lines: string[]) => void,
  ) {
    this.file = path.join(folder.uri.fsPath, ...AGENT_MAP_DIR.split('/'), 'events.jsonl');
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, `${AGENT_MAP_DIR}/events.jsonl`),
    );
    this.watcher.onDidCreate(() => this.poke());
    this.watcher.onDidChange(() => this.poke());
    this.poke();
  }

  /** Read new data now. Reads never overlap; a poke during a read schedules exactly one more. */
  poke(): void {
    if (this.reading) {
      this.again = true;
      return;
    }
    this.reading = true;
    void this.readNew()
      .catch(() => undefined) // a vanished or unreadable log just means "no events"
      .finally(() => {
        this.reading = false;
        if (this.again) {
          this.again = false;
          this.poke();
        }
      });
  }

  private async readNew(): Promise<void> {
    let stat;
    try {
      stat = await fs.stat(this.file);
    } catch {
      return;
    }

    if (this.ino !== undefined && stat.ino !== this.ino) {
      // The hook rotated the log (renamed it to .1). Finish the old file first so no step is lost.
      await this.readRange(this.file + '.1', this.offset, Infinity).catch(() => undefined);
      this.offset = 0;
      this.rest = '';
      this.decoder = new StringDecoder('utf8');
    } else if (stat.size < this.offset) {
      // Truncated by hand: start over from the top.
      this.offset = 0;
      this.rest = '';
    }
    this.ino = stat.ino;

    let skipPartialFirstLine = false;
    if (this.first) {
      this.first = false;
      if (stat.size > INITIAL_TAIL_BYTES) {
        this.offset = stat.size - INITIAL_TAIL_BYTES;
        skipPartialFirstLine = true;
      }
    }
    if (stat.size <= this.offset) return;
    await this.readRange(this.file, this.offset, stat.size, skipPartialFirstLine);
  }

  private async readRange(file: string, from: number, to: number, skipFirst = false): Promise<void> {
    const fh = await fs.open(file, 'r');
    try {
      const end = Number.isFinite(to) ? to : (await fh.stat()).size;
      if (end <= from) return;
      const buf = Buffer.alloc(end - from);
      const { bytesRead } = await fh.read(buf, 0, buf.length, from);
      this.offset = from + bytesRead;
      // StringDecoder keeps a multi-byte character that is split across reads intact.
      const { lines, rest } = splitLines(this.rest, this.decoder.write(buf.subarray(0, bytesRead)));
      this.rest = rest;
      if (skipFirst) lines.shift();
      if (lines.length) this.onLines(lines);
    } finally {
      await fh.close();
    }
  }

  dispose(): void {
    this.watcher.dispose();
  }
}
