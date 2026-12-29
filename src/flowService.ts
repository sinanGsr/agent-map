// State behind the flow map: which folders belong to it, the scan worker, and the links an AI suggested.
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import * as vscode from 'vscode';
import type { AgentService } from './agentService';
import { isExcluded } from './model/exclude';
import { applyAiLinks } from './flow/link';
import { graphKey, loadGraph } from './flow/graphCache';
import { LANG_BY_EXT } from './flow/extract';
import type { ScanRoot } from './flow/scan';
import type { AiLink, FlowGraph } from './shared/flow';

const LINKED_KEY = 'agentMap.flow.linkedFolders';
const AI_KEY = 'agentMap.flow.aiLinks';
/** Files change in bursts while an agent works. The rescan is cheap (cached), but not free. */
const RESCAN_MS = 800;
/** After the panel closed, the worker keeps the parsed files this long: reopening is then almost instant. */
const KEEP_WORKER_MS = 5 * 60_000;

export class FlowService implements vscode.Disposable {
  private worker: Worker | undefined;
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (g: FlowGraph) => void; reject: (e: Error) => void }>();
  private watchers: vscode.Disposable[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private freeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Straight from the code, without AI links. */
  private raw: FlowGraph | undefined;
  /** What `raw` was made from, see graphKey. */
  private rawKey = '';

  private readonly changed = new vscode.EventEmitter<void>();
  /** The graph is out of date, or the AI links changed. */
  readonly onDidChange = this.changed.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    readonly agent: AgentService,
  ) {
    agent.otherRoots = () => this.roots().map((r) => r.dir);
  }

  /** Workspace folders plus folders linked by hand, e.g. a backend in a repository of its own. */
  roots(): ScanRoot[] {
    const dirs = [...(vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath), ...this.linked()];
    const out: ScanRoot[] = [];
    for (const dir of dirs) {
      // A folder inside another one is already covered.
      if (dirs.some((d) => d !== dir && dir.startsWith(d + path.sep)) || out.some((r) => r.dir === dir)) continue;
      let key = path.basename(dir);
      for (let i = 2; out.some((r) => r.key === key); i++) key = `${path.basename(dir)}-${i}`;
      out.push({ key, dir });
    }
    return out;
  }

  linked(): string[] {
    return this.context.workspaceState.get<string[]>(LINKED_KEY, []);
  }

  async setLinked(dirs: string[]): Promise<void> {
    await this.context.workspaceState.update(LINKED_KEY, [...new Set(dirs)]);
    if (this.watchers.length) this.watch(); // only while the panel is open
    this.changed.fire();
  }

  aiLinks(): AiLink[] {
    return this.context.workspaceState.get<AiLink[]>(AI_KEY, []);
  }

  async setAiLinks(links: AiLink[]): Promise<void> {
    await this.context.workspaceState.update(AI_KEY, links);
    this.changed.fire();
  }

  /** The graph of the last scan, without AI links: what the AI is asked about. */
  codeGraph(): FlowGraph | undefined {
    return this.raw;
  }

  private input(): { roots: ScanRoot[]; hidden: string[]; key: string } {
    const roots = this.roots();
    const main = roots.find((r) => r.dir === this.agent.folder.uri.fsPath);
    // Hidden paths are relative to the first workspace folder; file keys start with the folder's name.
    const hidden = main ? this.agent.hidden().map((h) => `${main.key}/${h}`) : [];
    return { roots, hidden, key: graphKey(roots, hidden) };
  }

  /** The graph of the last scan, from memory or from disk. Possibly out of date: show it only until scan() is done. */
  async lastGraph(): Promise<FlowGraph | undefined> {
    const { key } = this.input();
    const file = this.graphFile();
    const raw = this.raw && this.rawKey === key ? this.raw : file ? await loadGraph(file, key) : undefined;
    return raw && applyAiLinks(raw, this.aiLinks());
  }

  private graphFile(): string | undefined {
    const dir = this.context.storageUri;
    return dir && vscode.Uri.joinPath(dir, 'flow-graph.json').fsPath;
  }

  async scan(): Promise<FlowGraph> {
    const { roots, hidden, key } = this.input();
    const id = this.nextId++;
    const raw = await new Promise<FlowGraph>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ensureWorker().postMessage({ id, roots, hidden, saveTo: this.graphFile() });
    });
    this.raw = raw;
    this.rawKey = key;
    return applyAiLinks(this.raw, this.aiLinks());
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
    return this.keyFor(vscode.Uri.file(path.join(this.agent.folder.uri.fsPath, rel)));
  }

  keyFor(uri: vscode.Uri): string | undefined {
    const root = this.roots().find((r) => uri.fsPath.startsWith(r.dir + path.sep));
    return root && `${root.key}/${path.relative(root.dir, uri.fsPath).split(path.sep).join('/')}`;
  }

  /** Watch for edits, only while the panel is open. */
  watch(): void {
    this.keepWorker();
    this.unwatch();
    for (const root of this.roots()) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root.dir), '**/*'));
      const onFile = (uri: vscode.Uri) => {
        const rel = path.relative(root.dir, uri.fsPath).split(path.sep).join('/');
        const ext = rel.slice(rel.lastIndexOf('.') + 1);
        // No extension may be a folder that was moved or deleted.
        if (isExcluded(rel) || (rel.includes('.') && !LANG_BY_EXT[ext] && !/(package\.json|pubspec\.yaml|go\.mod)$/.test(rel))) return;
        this.timer ??= setTimeout(() => {
          this.timer = undefined;
          this.changed.fire();
        }, RESCAN_MS);
      };
      this.watchers.push(w, w.onDidCreate(onFile), w.onDidChange(onFile), w.onDidDelete(onFile));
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
    const worker = new Worker(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'flowWorker.js').fsPath);
    worker.on('message', (msg: { id: number; graph?: FlowGraph; error?: string }) => {
      const w = this.waiting.get(msg.id);
      this.waiting.delete(msg.id);
      if (msg.graph) w?.resolve(msg.graph);
      else w?.reject(new Error(msg.error));
    });
    worker.on('error', (err) => {
      if (this.worker === worker) this.worker = undefined; // a new one is started on the next scan
      this.fail(err);
    });
    return (this.worker = worker);
  }

  dispose(): void {
    this.unwatch();
    this.freeWorker();
    this.changed.dispose();
  }
}
