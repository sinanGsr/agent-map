// What the worker does for one message. Apart from worker.ts, so that tests can run it without a thread.
import type { FlowGraph } from '../shared/flow';
import { graphKey, GraphSaver, hashOf } from './graphCache';
import { FlowScanner, type Changes, type ScanRoot } from './scan';

export interface ScanRequest {
  id: number;
  roots: ScanRoot[];
  hidden: string[];
  /** Missing: look at every file. */
  changes?: Changes;
  /** Hash of the graph the extension host has. */
  have?: string;
  saveTo?: string;
}

export type ScanReply =
  /** `json` is missing when the host already has this graph. Text, because the host reads it 3 times faster than an object. */
  | { id: number; hash: string; json?: string }
  | { id: number; error: string };

/** While an agent works, the graph can change every second. Not every version is worth megabytes on a slow disk. */
const SAVE_MS = 15_000;

export class ScanJobs {
  private readonly scanner = new FlowScanner();
  private readonly saver = new GraphSaver();
  /** One at a time: scans share the cache. */
  private last: Promise<unknown> = Promise.resolve();
  private done: { graph: FlowGraph; hash: string } | undefined;
  private unsaved: (() => Promise<unknown>) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  run(msg: ScanRequest): Promise<ScanReply> {
    const reply = this.last.then(() => this.scan(msg)).catch((err): ScanReply => ({ id: msg.id, error: (err as Error).message }));
    this.last = reply;
    return reply;
  }

  private async scan({ id, roots, hidden, changes, have, saveTo }: ScanRequest): Promise<ScanReply> {
    const graph = await this.scanner.scan(roots, hidden, changes);
    // The scanner gives the same object back when no fact has changed.
    if (this.done?.graph === graph && this.done.hash === have) return { id, hash: have };
    const json = JSON.stringify(graph);
    const hash = hashOf(json);
    this.done = { graph, hash };
    if (saveTo) this.saveSoon(() => this.saver.save(saveTo, graphKey(roots, hidden), graph, json));
    return hash === have ? { id, hash } : { id, hash, json };
  }

  private saveSoon(save: () => Promise<unknown>): void {
    this.unsaved = save;
    this.timer ??= setTimeout(() => void this.flush(), SAVE_MS);
  }

  /** Save what is waiting now. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const save = this.unsaved;
    this.unsaved = undefined;
    await save?.();
  }
}
