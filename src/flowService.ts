// State behind the flow map: which folders belong to it, the scan worker, and the links an AI suggested.
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import * as vscode from 'vscode';
import type { AgentService } from './agentService';
import { isExcluded } from './model/exclude';
import { ChangeLog, Pace } from './flow/changes';
import { applyAiLinks } from './flow/link';
import { graphKey, loadSaved } from './flow/graphCache';
import type { ScanReply, ScanRequest } from './flow/jobs';
import { hiddenKeys, pathOfKey } from './flow/hiding';
import { keyOfPath, relIn, rootsOf } from './flow/roots';
import type { ScanRoot } from './flow/scan';
import { mayMatter } from './flow/walk';
import type { AiLink, FlowGraph } from './shared/flow';

const LINKED_KEY = 'agentMap.flow.linkedFolders';
const AI_KEY = 'agentMap.flow.aiLinks';
/** After the panel closed, the worker keeps the parsed files this long: reopening is then almost instant. */
const KEEP_WORKER_MS = 5 * 60_000;
/** Right after the start the editor and every other extension are busy too. */
const SETTLE_MS = 4000;
const MAX_KNOWN_KEYS = 20_000;
/** Without limits the worker lets garbage pile up first: 700 MB instead of 280 for 10,000 files. */
const LIMITS = { maxYoungGenerationSizeMb: 32, maxOldGenerationSizeMb: 1024 };

/** A graph, and what it was made from (see graphKey). */
interface Known {
  key: string;
  hash?: string;
  /** Straight from the code, without AI links. */
  raw: FlowGraph;
  /** From a scan of this session, not from disk. */
  scanned: boolean;
}

export class FlowService implements vscode.Disposable {
  private worker: Worker | undefined;
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (r: Exclude<ScanReply, { error: string }>) => void; reject: (e: Error) => void }>();
  private watchers: vscode.Disposable[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private freeTimer: ReturnType<typeof setTimeout> | undefined;
  private last: Known | undefined;
  /** `last` with the AI links. Kept, so that the same input gives the same object: see scan(). */
  private shown: { raw: FlowGraph; graph: FlowGraph } | undefined;
  private readonly log = new ChangeLog();
  private readonly pace = new Pace();
  private readonly started = Date.now();
  /** Asked for with every file of every activity message, so worked out only when folders change. */
  private rootList: ScanRoot[] | undefined;
  private readonly keys = new Map<string, string | undefined>();
  private readonly folders: vscode.Disposable;

  private readonly changed = new vscode.EventEmitter<void>();
  /** The graph is out of date, or the AI links changed. */
  readonly onDidChange = this.changed.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    readonly agent: AgentService,
  ) {
    agent.otherRoots = () => this.roots().map((r) => r.dir);
    this.folders = vscode.workspace.onDidChangeWorkspaceFolders(() => this.foldersChanged());
  }

  private foldersChanged(): void {
    this.rootList = undefined;
    this.keys.clear();
    if (this.watchers.length) this.watch(); // only while the panel is open
    this.changed.fire();
  }

  /** Workspace folders plus folders linked by hand, e.g. a backend in a repository of its own. */
  roots(): ScanRoot[] {
    return (this.rootList ??= rootsOf([
      ...(vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath),
      ...this.linked(),
    ]));
  }

  linked(): string[] {
    return this.context.workspaceState.get<string[]>(LINKED_KEY, []);
  }

  async setLinked(dirs: string[]): Promise<void> {
    await this.context.workspaceState.update(LINKED_KEY, [...new Set(dirs)]);
    this.foldersChanged();
  }

  aiLinks(): AiLink[] {
    return this.context.workspaceState.get<AiLink[]>(AI_KEY, []);
  }

  async setAiLinks(links: AiLink[]): Promise<void> {
    await this.context.workspaceState.update(AI_KEY, links);
    this.shown = undefined;
    this.changed.fire();
  }

  /** The graph of the last scan, without AI links: what the AI is asked about. */
  codeGraph(): FlowGraph | undefined {
    return this.last?.scanned ? this.last.raw : undefined;
  }

  private input(): { roots: ScanRoot[]; hidden: string[]; key: string } {
    const roots = this.roots();
    const hidden = hiddenKeys(roots, this.agent.folder.uri.fsPath, this.agent.hidden());
    return { roots, hidden, key: graphKey(roots, hidden) };
  }

  /** The graph of the last scan, from memory or from disk. Possibly out of date: show it only until scan() is done. */
  async lastGraph(): Promise<FlowGraph | undefined> {
    const { key } = this.input();
    if (this.last?.key !== key) {
      const file = this.graphFile();
      const saved = file && (await loadSaved(file, key));
      if (!saved) return undefined;
      this.last = { key, raw: saved.graph, hash: saved.hash, scanned: false };
    }
    return this.withAiLinks(this.last.raw);
  }

  private withAiLinks(raw: FlowGraph): FlowGraph {
    if (this.shown?.raw !== raw) this.shown = { raw, graph: applyAiLinks(raw, this.aiLinks()) };
    return this.shown.graph;
  }

  /** Resolves when the editor has started up. Wait for it when there is something to show already. */
  async settled(): Promise<void> {
    const left = this.started + SETTLE_MS - Date.now();
    if (left > 0) await new Promise((r) => setTimeout(r, left));
  }

  private graphFile(): string | undefined {
    const dir = this.context.storageUri;
    return dir && vscode.Uri.joinPath(dir, 'flow-graph.json').fsPath;
  }

  /** The next scan looks at every file, not only at those the watcher reported. */
  lookAtAll(): void {
    this.log.lose();
  }

  /** Gives the same object as last time when nothing changed: then there is nothing to send to the map either. */
  async scan(): Promise<FlowGraph> {
    const { roots, hidden, key } = this.input();
    const id = this.nextId++;
    const changes = this.log.take();
    const known = this.last?.key === key ? this.last : undefined;
    const start = Date.now();
    try {
      const reply = await new Promise<Exclude<ScanReply, { error: string }>>((resolve, reject) => {
        this.waiting.set(id, { resolve, reject });
        const request: ScanRequest = { id, roots, hidden, changes, have: known?.hash, saveTo: this.graphFile() };
        this.ensureWorker().postMessage(request);
      });
      const raw = reply.json === undefined ? known!.raw : (JSON.parse(reply.json) as FlowGraph);
      this.last = { key, hash: reply.hash, raw, scanned: true };
    } catch (err) {
      this.lookAtAll(); // what the watcher reported is used up
      throw err;
    }
    this.pace.scanned(changes && Date.now() - start);
    return this.withAiLinks(this.last.raw);
  }

  /** File key -> path on disk, only for files inside a known folder. */
  locate(key: string): vscode.Uri | undefined {
    const root = this.roots().find((r) => key.startsWith(r.key + '/'));
    if (!root) return undefined;
    const abs = path.resolve(root.dir, key.slice(root.key.length + 1));
    return abs.startsWith(root.dir + path.sep) ? vscode.Uri.file(abs) : undefined;
  }

  /** Path relative to the agent's folder -> file key. */
  keyOf(rel: string): string | undefined {
    if (!this.keys.has(rel)) {
      if (this.keys.size > MAX_KNOWN_KEYS) this.keys.clear();
      this.keys.set(rel, keyOfPath(this.roots(), path.join(this.agent.folder.uri.fsPath, rel)));
    }
    return this.keys.get(rel);
  }

  /** File key -> the path by which it can be hidden; only for what is in the first workspace folder. */
  pathOf(key: string): string | undefined {
    return pathOfKey(this.roots(), this.agent.folder.uri.fsPath, key);
  }

  keyFor(uri: vscode.Uri): string | undefined {
    return keyOfPath(this.roots(), uri.fsPath);
  }

  /** Watch for edits, only while the panel is open. */
  watch(): void {
    this.keepWorker();
    this.unwatch();
    this.lookAtAll(); // nobody watched until now
    for (const root of this.roots()) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root.dir), '**/*'));
      const onFile = (uri: vscode.Uri, moved: boolean) => {
        const rel = relIn(root, uri.fsPath);
        if (!rel || isExcluded(rel)) return;
        const matters = mayMatter(rel);
        // "v1.2" that comes or goes may be a folder, so it is noted, but no reason to scan at once.
        if (moved) this.log.move(`${root.key}/${rel}`);
        else if (matters) this.log.edit(`${root.key}/${rel}`);
        if (!matters) return;
        this.timer ??= setTimeout(() => {
          this.timer = undefined;
          this.changed.fire();
        }, this.pace.wait());
      };
      this.watchers.push(w, w.onDidCreate((u) => onFile(u, true)), w.onDidChange((u) => onFile(u, false)), w.onDidDelete((u) => onFile(u, true)));
    }
  }

  /** The panel closed: stop watching at once, and free the worker with its cache if it stays closed. */
  release(): void {
    this.unwatch();
    this.keepWorker();
    this.freeTimer = setTimeout(() => this.freeWorker(), KEEP_WORKER_MS);
  }

  private keepWorker(): void {
    if (this.freeTimer) clearTimeout(this.freeTimer);
    this.freeTimer = undefined;
  }

  private freeWorker(): void {
    this.keepWorker();
    void this.worker?.terminate();
    this.worker = undefined;
    this.fail(new Error('closed'));
  }

  private unwatch(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.watchers.forEach((w) => w.dispose());
    this.watchers = [];
  }

  private fail(err: Error): void {
    for (const w of this.waiting.values()) w.reject(err);
    this.waiting.clear();
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'flowWorker.js').fsPath, { resourceLimits: LIMITS });
    worker.on('message', (msg: ScanReply) => {
      const w = this.waiting.get(msg.id);
      this.waiting.delete(msg.id);
      if ('error' in msg) w?.reject(new Error(msg.error));
      else w?.resolve(msg);
    });
    worker.on('error', (err) => {
      if (this.worker === worker) this.worker = undefined; // a new one is started on the next scan
      this.fail(err);
    });
    return (this.worker = worker);
  }

  dispose(): void {
    this.unwatch();
    this.folders.dispose();
    this.freeWorker();
    this.changed.dispose();
  }
}
