// Everything Agent Map knows about the workspace, independent of any UI:
// what Claude Code did -> change sets, and the file watcher -> file index + attribution.
// Lives from activation until VS Code closes; the map panel and the sidebar only read from it.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ChangeSetStore, STALE_MS, summarize, type ChangeSet } from './model/changeSets';
import { parseEventLine, toProjectRelative, toWorkspaceRelative, type AgentEvent } from './model/events';
import { isExcluded } from './model/exclude';
import { realPath } from './chat/editorLink';
import { EventsFollower } from './sources/eventsFollower';
import { FileIndex } from './sources/fileIndex';
import { hooksIn } from './sources/hooks/installHooks';
import { TranscriptFollower } from './sources/transcripts';
import type { FileActivity, HostToWebview } from './shared/messages';

/** How long a watcher event waits for a hook line that explains it (see attributeLater). */
const ATTRIBUTION_DELAY_MS = 1000;
/** A save from the VS Code editor within this window is the user's, not the agent's. */
const USER_SAVE_MS = 3000;

const HIDDEN_KEY = 'agentMap.hidden';

type Recording = 'hooks' | 'sessions' | 'off';
type FsKind = 'create' | 'change' | 'delete';

export class AgentService implements vscode.Disposable {
  readonly store = new ChangeSetStore();
  readonly files: FileIndex;

  /** Where Claude's work is read from. Never both: every step would count twice. */
  private source: { kind: Recording; follower?: vscode.Disposable } | undefined;
  private choosing: Promise<void> = Promise.resolve();
  /** Sessions of the chat next to the map, which reports its own steps. */
  private readonly chatSessions = new Set<string>();

  /** Change set shown on the floor. null = always the newest. */
  private selectedId: string | null = null;
  private readonly pendingFs: { kind: FsKind; path: string; at: number }[] = [];
  private disposed = false;
  private staleTimer: ReturnType<typeof setTimeout> | undefined;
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

    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'));
    watcher.onDidCreate((uri) => this.onFs('create', uri));
    watcher.onDidChange((uri) => this.onFs('change', uri));
    watcher.onDidDelete((uri) => this.onFs('delete', uri));

    this.disposables.push(
      watcher,
      this.files,
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('agentMap.recordClaude')) void this.chooseSource();
      }),
      this.setsChanged,
      this.setsChanged.event(() => this.watchForSilence()),
      this.hiddenChanged,
      vscode.workspace.onDidSaveTextDocument((doc) => {
        const rel = this.rel(doc.uri);
        if (rel) this.userSaves.set(rel, Date.now());
      }),
    );
    void this.chooseSource();
  }

  /** The hooks when they are installed, else Claude Code's own session files. Call it when that may have changed. */
  chooseSource(): Promise<void> {
    return (this.choosing = this.choosing.then(async () => {
      const kind: Recording = (await hooksIn(this.folder.uri).catch(() => undefined)) ? 'hooks'
        : vscode.workspace.getConfiguration('agentMap').get('recordClaude', true) ? 'sessions' : 'off';
      if (this.disposed || kind === this.source?.kind) return;
      const history = !this.source; // after a switch, the past was already read from the other one
      this.source?.follower?.dispose();
      this.source = { kind, follower: this.follow(kind, history) };
      this.setsChanged.fire();
    }));
  }

  private follow(kind: Recording, history: boolean): vscode.Disposable | undefined {
    if (kind === 'off') return undefined;
    if (kind === 'hooks') return new EventsFollower(this.folder, (lines) => this.onLines(lines), history);
    const root = this.folder.uri.fsPath;
    const home = realPath(root);
    const relative = (file: string, cwd: string | undefined) => {
      const abs = path.resolve(cwd ?? root, file);
      // Claude Code uses real paths; the project may have been opened through a symbolic link.
      return toProjectRelative(abs, root, this.otherRoots()) ?? toProjectRelative(abs, home, this.otherRoots());
    };
    return new TranscriptFollower(home, { relative }, (id) => this.chatSessions.has(id), (events) => {
      let changed = false;
      for (const e of events) if (this.store.apply(e)) changed = true;
      if (changed) this.setsChanged.fire();
    }, history);
  }

  /** Undefined: not known yet. */
  recording(): boolean | undefined {
    return this.source && this.source.kind !== 'off';
  }

  /** `own` false: it goes on elsewhere, e.g. in a terminal, and is followed like any other. */
  ownSession(id: string, own = true): void {
    if (own) this.chatSessions.add(id);
    else this.chatSessions.delete(id);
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

  /** A closed terminal says nothing any more. Tell the views when that counts as finished, or the map waits forever. */
  private watchForSilence(): void {
    clearTimeout(this.staleTimer);
    // Every session, not only the one shown: the list and the warning about lost calls wait for all of them.
    const running = this.store.sets.filter((s) => this.isRunning(s));
    if (!running.length) return;
    const first = Math.min(...running.map((s) => s.lastActivity));
    this.staleTimer = setTimeout(() => this.setsChanged.fire(), first + STALE_MS - Date.now() + 1000);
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
    const young = this.pendingFs.findIndex((p) => now - p.at < ATTRIBUTION_DELAY_MS);
    // Cut out at once: another branch or a generator brings thousands.
    for (const { kind, path, at } of this.pendingFs.splice(0, young < 0 ? this.pendingFs.length : young)) {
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
    this.disposed = true;
    this.source?.follower?.dispose();
    if (this.fsTimer) clearTimeout(this.fsTimer);
    clearTimeout(this.staleTimer);
    this.disposables.forEach((d) => d.dispose());
  }
}
