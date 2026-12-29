// Everything Agent Map knows about the workspace, independent of any UI:
// hook events -> change sets, and the file watcher -> file index + attribution.
// Lives from activation until VS Code closes; the map panel and the sidebar only read from it.
import * as vscode from 'vscode';
import { ChangeSetStore, summarize, type ChangeSet } from './model/changeSets';
import { parseEventLine, toWorkspaceRelative, type AgentEvent } from './model/events';
import { isExcluded } from './model/exclude';
import { EventsFollower } from './sources/eventsFollower';
import { FileIndex } from './sources/fileIndex';
import type { FileActivity, HostToWebview } from './shared/messages';

/** How long a watcher event waits for a hook line that explains it (see attributeLater). */
const ATTRIBUTION_DELAY_MS = 1000;
/** A save from the VS Code editor within this window is the user's, not the agent's. */
const USER_SAVE_MS = 3000;

const HIDDEN_KEY = 'agentMap.hidden';

type FsKind = 'create' | 'change' | 'delete';

export class AgentService implements vscode.Disposable {
  readonly store = new ChangeSetStore();
  readonly files: FileIndex;
  readonly follower: EventsFollower;

  /** Change set shown on the floor. null = always the newest. */
  private selectedId: string | null = null;
  private readonly pendingFs: { kind: FsKind; path: string; at: number }[] = [];
  private fsTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly userSaves = new Map<string, number>();
  private readonly disposables: vscode.Disposable[] = [];

  /** The other folders of the map (workspace or added by hand). Claude's work there belongs to the trail as well. */
  otherRoots: () => string[] = () => [];

  private readonly setsChanged = new vscode.EventEmitter<void>();
  /** Change sets or the selection changed. */
  readonly onDidChangeSets = this.setsChanged.event;

  private readonly hiddenChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeHidden = this.hiddenChanged.event;

  constructor(
    readonly folder: vscode.WorkspaceFolder,
    /** Per-workspace extension storage: hidden folders live here, not in any settings file. */
    private readonly state: vscode.Memento,
  ) {
    this.files = new FileIndex(folder);
    this.follower = new EventsFollower(folder, (lines) => this.onLines(lines));

    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'));
    watcher.onDidCreate((uri) => this.onFs('create', uri));
    watcher.onDidChange((uri) => this.onFs('change', uri));
    watcher.onDidDelete((uri) => this.onFs('delete', uri));

    this.disposables.push(
      watcher,
      this.files,
      this.follower,
      this.setsChanged,
      this.hiddenChanged,
      vscode.workspace.onDidSaveTextDocument((doc) => {
        const rel = this.rel(doc.uri);
        if (rel) this.userSaves.set(rel, Date.now());
      }),
    );
  }

  rel(uri: vscode.Uri): string | undefined {
    return uri.scheme === 'file' ? toWorkspaceRelative(uri.fsPath, this.folder.uri.fsPath) : undefined;
  }

  hidden(): string[] {
    return this.state.get<string[]>(HIDDEN_KEY, []);
  }

  async setHidden(paths: string[]): Promise<void> {
    await this.state.update(HIDDEN_KEY, paths);
    this.hiddenChanged.fire();
  }

  selected(): ChangeSet | undefined {
    return (this.selectedId && this.store.get(this.selectedId)) || this.store.newest();
  }

  select(id: string): void {
    // Picking the newest means "follow along" again, so the floor keeps up with new prompts.
    this.selectedId = id === this.store.newest()?.id ? null : id;
    this.setsChanged.fire();
  }

  isRunning(set: ChangeSet): boolean {
    return this.store.isRunning(set, Date.now());
  }

  /** Payload for the floor colors and the lifted cards. */
  activity(): Omit<Extract<HostToWebview, { type: 'activity' }>, 'type'> {
    const set = this.selected();
    if (!set) return { label: null, summary: '', running: false, files: {}, latest: null, trail: [] };
    const files: Record<string, FileActivity> = {};
    for (const step of set.steps) {
      const prev = files[step.path];
      files[step.path] = {
        state: set.files.get(step.path)!,
        step: step.n,
        lines: (prev?.lines ?? 0) + step.added + step.removed,
      };
    }
    return {
      label: set.label,
      summary: summarize(set),
      running: this.isRunning(set),
      files,
      latest: set.steps.at(-1)?.path ?? null,
      trail: set.steps.map((s) => ({ n: s.n, path: s.path, action: s.action, lines: s.added + s.removed })),
    };
  }

  private onLines(lines: string[]): void {
    const root = this.folder.uri.fsPath;
    const others = this.otherRoots();
    let changed = false;
    for (const line of lines) {
      const event = parseEventLine(line, root, others);
      if (event && this.store.apply(event)) changed = true;
    }
    if (changed) this.setsChanged.fire();
  }

  /** What the chat saw itself. Only for conversations the hooks do not report, or every step would count twice. */
  applyEvent(event: AgentEvent): void {
    if (this.store.apply(event)) this.setsChanged.fire();
  }

  private onFs(kind: FsKind, uri: vscode.Uri): void {
    const rel = this.rel(uri);
    if (!rel || isExcluded(rel)) return;

    // Floor: only create and delete change the layout. Content edits keep tile sizes stable.
    if (kind === 'create') void this.files.onCreate(uri, rel);
    else if (kind === 'delete') this.files.onDelete(rel);

    // Change sets: only while Claude is working, otherwise it is the user's own edit.
    if (this.store.running(Date.now())) this.attributeLater(kind, rel);
  }

  /**
   * The watcher usually fires before the hook line for the same edit has been read.
   * Waiting a moment lets the hook explain it first ("Edit boat.dart"), so the watcher only
   * adds steps for what no tool reported: `rm` in Bash, code generators, formatters.
   */
  private attributeLater(kind: FsKind, path: string): void {
    this.pendingFs.push({ kind, path, at: Date.now() });
    this.fsTimer ??= setTimeout(() => this.flushFs(), ATTRIBUTION_DELAY_MS);
  }

  private flushFs(): void {
    this.fsTimer = undefined;
    const now = Date.now();
    let changed = false;
    while (this.pendingFs.length && now - this.pendingFs[0].at >= ATTRIBUTION_DELAY_MS) {
      const { kind, path, at } = this.pendingFs.shift()!;
      const saved = this.userSaves.get(path);
      if (saved !== undefined && Math.abs(at - saved) < USER_SAVE_MS) continue;
      if (this.store.applyFs(kind, path, at)) changed = true;
    }
    if (this.pendingFs.length) {
      this.fsTimer = setTimeout(() => this.flushFs(), ATTRIBUTION_DELAY_MS - (now - this.pendingFs[0].at));
    }
    for (const [path, at] of this.userSaves) if (now - at > USER_SAVE_MS) this.userSaves.delete(path);
    if (changed) this.setsChanged.fire();
  }

  dispose(): void {
    if (this.fsTimer) clearTimeout(this.fsTimer);
    this.disposables.forEach((d) => d.dispose());
  }
}
