// The list of workspace files shown on the floor, kept up to date incrementally.
// Full scan once (when the map first opens), then only watcher deltas.
import * as vscode from 'vscode';
import type { FileTuple } from '../shared/messages';
import { scanFiles } from '../model/workspaceScan';

export class FileIndex implements vscode.Disposable {
  private files = new Map<string, number>();
  // Pending delta for the webview. Add-then-remove inside one window cancels out.
  private added = new Map<string, number>();
  private removed = new Set<string>();
  private scanning: Promise<void> | undefined;
  /** Every folder there is or was. */
  private readonly folders = new Set<string>();
  truncated = false;

  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly folder: vscode.WorkspaceFolder) {}

  /** Scan on first use only: nobody pays for the scan until the map is opened. */
  ready(): Promise<void> {
    return (this.scanning ??= this.scan());
  }

  rescan(): Promise<void> {
    this.scanning = this.scan();
    return this.scanning;
  }

  all(): FileTuple[] {
    return [...this.files];
  }

  get size(): number {
    return this.files.size;
  }

  /** Delta since the last call. Returns null if nothing changed. */
  takeDelta(): { added: FileTuple[]; removed: string[] } | null {
    if (this.added.size === 0 && this.removed.size === 0) return null;
    const delta = { added: [...this.added], removed: [...this.removed] };
    this.added.clear();
    this.removed.clear();
    return delta;
  }

  async onCreate(uri: vscode.Uri, rel: string): Promise<void> {
    if (!this.scanning) return; // not scanned yet: the scan will see it
    let stat: vscode.FileStat;
    try {
      stat = await vscode.workspace.fs.stat(uri);
    } catch {
      return; // already gone again
    }
    if (stat.type & vscode.FileType.Directory) {
      // A folder moved or copied in can arrive as one event: list what is inside.
      const { entries } = await scanFiles(this.folder, uri);
      entries.forEach((e) => this.add(e.path, e.bytes));
    } else {
      this.add(rel, stat.size);
    }
    this.changed.fire();
  }

  onDelete(rel: string): void {
    if (!this.scanning) return;
    let any = false;
    if (this.files.has(rel)) {
      this.remove(rel);
      any = true;
    }
    // Only a folder needs the search. With another branch, thousands of single files go.
    if (!this.folders.has(rel)) return void (any && this.changed.fire());
    const prefix = rel + '/';
    for (const path of this.files.keys()) {
      if (path.startsWith(prefix)) {
        this.remove(path);
        any = true;
      }
    }
    if (any) this.changed.fire();
  }

  private add(path: string, bytes: number): void {
    if (this.files.has(path)) return;
    this.files.set(path, bytes);
    this.noteFolders(path);
    if (!this.removed.delete(path)) this.added.set(path, bytes);
  }

  private noteFolders(path: string): void {
    for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
      const dir = path.slice(0, i);
      if (this.folders.has(dir)) return;
      this.folders.add(dir);
    }
  }

  private remove(path: string): void {
    this.files.delete(path);
    if (!this.added.delete(path)) this.removed.add(path);
  }

  private async scan(): Promise<void> {
    const { entries, truncated } = await scanFiles(this.folder);
    this.files = new Map(entries.map((e) => [e.path, e.bytes]));
    for (const path of this.files.keys()) this.noteFolders(path);
    this.truncated = truncated;
    this.added.clear();
    this.removed.clear();
  }

  dispose(): void {
    this.changed.dispose();
  }
}
