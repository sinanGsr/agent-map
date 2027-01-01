// Keeps the small Git graph on the map up to date, only while the map is visible. Git itself tells when something
// happened, by writing its files; nothing is polled.
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { FlowService } from './flowService';
import type { FlowToWebview, GitRepo } from './shared/flow';
import { git, repoDirs, repoFacts } from './sources/git';

const SETTLE_MS = 600;
/** More say nothing about single screens, and the message stays small. */
const MAX_FILES = 300;

export class GitCorner {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private watchers: vscode.Disposable[] = [];
  /** The repositories being watched. */
  private watched = '';
  private running = false;
  private again = false;
  private last = '';
  private disposed = false;

  constructor(private readonly service: FlowService, private readonly visible: () => boolean, private readonly post: (m: FlowToWebview) => void) {}

  /** A new webview has nothing yet. */
  fresh(): void {
    this.last = '';
    this.soon();
  }

  soon(): void {
    if (!this.disposed) this.timer ??= setTimeout(() => void this.look(), SETTLE_MS);
  }

  private async look(): Promise<void> {
    this.timer = undefined;
    if (!this.visible()) return; // `fresh` comes when it is shown again
    if (this.running) return void (this.again = true);
    this.running = true;
    try {
      const dirs = await repoDirs(this.service.roots().map((r) => r.dir));
      await this.watch(dirs);
      const repos = (await Promise.all(dirs.map((d) => this.repo(d).catch(() => undefined)))).filter((r) => !!r);
      const msg: FlowToWebview = { type: 'git', repos };
      const text = JSON.stringify(msg);
      if (!this.disposed && this.visible() && text !== this.last) {
        this.last = text;
        this.post(msg);
      }
    } finally {
      this.running = false;
      if (this.again) this.soon();
      this.again = false;
    }
  }

  private async repo(dir: string): Promise<GitRepo | undefined> {
    const facts = await repoFacts(dir);
    if (!facts) return undefined;
    const keys = (files: string[]) => files.slice(0, MAX_FILES).flatMap((f) => this.service.keyFor(vscode.Uri.file(path.join(dir, f))) ?? []);
    const { uncommitted, commits, ...rest } = facts;
    return {
      ...rest, name: path.basename(dir), changed: uncommitted.length, uncommitted: keys(uncommitted),
      commits: commits.map(({ files, ...c }) => ({ ...c, files: keys(files), fileCount: files.length })),
    };
  }

  /** HEAD, branches and the index. In a worktree these lie in two places. */
  private async watch(dirs: string[]): Promise<void> {
    if (this.watched === dirs.join('\n')) return;
    this.unwatch();
    const places = new Set<string>();
    for (const dir of dirs) {
      const out = await git(dir, 'rev-parse', '--git-dir', '--git-common-dir').then((b) => b.toString().trim().split('\n'), () => []);
      for (const p of out) places.add(path.resolve(dir, p));
    }
    if (this.disposed) return;
    this.watched = dirs.join('\n');
    for (const place of places) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(place), '{HEAD,index,packed-refs,refs/**}'));
      const soon = () => this.soon();
      this.watchers.push(w, w.onDidCreate(soon), w.onDidChange(soon), w.onDidDelete(soon));
    }
  }

  private unwatch(): void {
    this.watchers.forEach((w) => w.dispose());
    this.watchers = [];
    this.watched = '';
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.unwatch();
  }
}
