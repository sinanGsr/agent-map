// The editor side of the chat box: what is open or selected, files to mention, images to attach.
import { realpathSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { FlowService } from '../flowService';
import { IMAGE_MAX_BYTES, type ChatImage, type ChatToWebview } from '../shared/chat';
import { mention, searchFiles } from './mentions';

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

export class EditorLink implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[];
  private current: Extract<ChatToWebview, { type: 'chatEditor' }> = { type: 'chatEditor', name: '', text: '' };

  private query: string | undefined;

  constructor(
    private readonly flow: FlowService,
    private readonly post: (msg: ChatToWebview) => void,
  ) {
    this.disposables = [
      vscode.window.onDidChangeActiveTextEditor(() => this.update()),
      vscode.window.onDidChangeTextEditorSelection(() => this.update()),
    ];
    this.update();
  }

  /** Offered as a button. Never added to a message by itself: that would cost tokens nobody asked for. */
  active(): ChatToWebview {
    return this.current;
  }

  private update(): void {
    const editor = vscode.window.activeTextEditor;
    // No editor: the map itself has the focus. The file from before is still the one the user means.
    if (!editor || editor.document.uri.scheme !== 'file') return;
    const s = editor.selection;
    const file = editor.document.uri.fsPath;
    // A selection that ends at the start of a line does not include that line.
    const to = s.end.character === 0 && s.end.line > s.start.line ? s.end.line : s.end.line + 1;
    const lines = s.isEmpty ? undefined : { from: s.start.line + 1, to };
    const name = path.basename(file) + (lines ? (lines.from === lines.to ? `, line ${lines.from}` : `, lines ${lines.from}-${lines.to}`) : '');
    const text = mention(this.short(file), lines);
    if (name === this.current.name && text === this.current.text) return;
    this.current = { type: 'chatEditor', name, text };
    this.post(this.current);
  }

  /** Relative to the folder Claude Code runs in. */
  private short(file: string): string {
    const root = this.flow.agent.folder.uri.fsPath;
    return file.startsWith(root + path.sep) ? path.relative(root, file).split(path.sep).join('/') : file;
  }

  async search(query: string): Promise<void> {
    this.query = query;
    const { files } = this.flow.agent;
    await files.ready();
    // The first list of files can take seconds, and the user types on meanwhile: only answer the last question.
    // The timeout lets key presses that have already arrived go first.
    await new Promise((done) => setTimeout(done));
    if (query !== this.query) return;
    this.query = undefined; // the same question twice needs one answer
    const found = searchFiles(files.all().map(([p]) => p), query);
    this.post({ type: 'chatFiles', query, files: found.map((p) => ({ path: p, text: mention(p) })) });
  }

  /** The "+" button: images become part of the message, other files are mentioned. */
  async attach(): Promise<void> {
    const uris = await vscode.window.showOpenDialog({ canSelectMany: true, defaultUri: this.flow.agent.folder.uri, openLabel: 'Attach' });
    await this.add(uris ?? []);
  }

  async dropped(uris: string[]): Promise<void> {
    await this.add(uris.map((u) => vscode.Uri.parse(u)).filter((u) => u.scheme === 'file'));
  }

  private async add(uris: vscode.Uri[]): Promise<void> {
    for (const uri of uris) {
      const type = IMAGE_TYPES[path.extname(uri.fsPath).slice(1).toLowerCase()];
      if (!type) this.post({ type: 'chatInsert', text: mention(this.short(uri.fsPath)) });
      else if ((await stat(uri.fsPath)).size > IMAGE_MAX_BYTES) void vscode.window.showWarningMessage(`Agent Map: ${path.basename(uri.fsPath)} is too large. Images can have up to 3.5 MB.`);
      else {
        const image: ChatImage = { type, data: (await readFile(uri.fsPath)).toString('base64') };
        this.post({ type: 'chatImage', image });
      }
    }
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}

export function realPath(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}
