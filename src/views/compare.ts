// "Compare with last commit": VS Code's own diff, left the last commit, right the file as it is now.
// Meant for what Claude changed outside the chat. Git cannot tell who changed something, so the words here
// never say "Claude's changes": the user's own uncommitted edits are in the diff too.
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { committedText } from '../sources/committed';

export const COMPARE = 'agentMap.compare';

const SCHEME = 'agent-map-commit';
const MOST_KEPT = 20;
const STATUS_MS = 4000;
const EMPTY = 'empty';
/** Shown after a restart of VS Code, for example. An empty side would claim that the commit had nothing. */
const GONE = 'This comparison is no longer kept. Close it, and choose "Compare with last commit" again.\n';

/** Texts of the last commit, by the path of their document. */
const texts = new Map<string, string>();
let count = 0;

export function registerCompare(): vscode.Disposable {
  return vscode.Disposable.from(
    vscode.commands.registerCommand(COMPARE, async (uri?: vscode.Uri) => {
      const file = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (file) await compareWithLastCommit(file);
      else void vscode.window.showInformationMessage('Agent Map: open a file first, to compare it with the last commit.');
    }),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      provideTextDocumentContent: (uri) => (uri.query === EMPTY ? '' : texts.get(uri.path) ?? GONE),
    }),
    vscode.workspace.onDidCloseTextDocument(({ uri }) => {
      if (uri.scheme === SCHEME) texts.delete(uri.path);
    }),
    { dispose: () => texts.clear() },
  );
}

/** Needs registerCompare() to have run. Never throws. */
export async function compareWithLastCommit(uri: vscode.Uri): Promise<void> {
  const name = path.basename(uri.fsPath);
  try {
    if (uri.scheme !== 'file') return void vscode.window.showInformationMessage(`Agent Map: ${name} is not a file on the disk, so there is no last commit to compare it with.`);
    await compare(uri, name);
  } catch (err) {
    void vscode.window.showErrorMessage(`Agent Map: could not compare ${name}. ${err instanceof Error ? err.message : err}`);
  }
}

async function compare(uri: vscode.Uri, name: string): Promise<void> {
  const last = await committedText(uri.fsPath);
  const exists = existsSync(uri.fsPath);
  if (last.kind === 'text') {
    await diff(documentOf(name, last.text), exists ? uri : documentOf(name), `${name} (last commit ↔ now)`);
  } else if (!exists) {
    void vscode.window.showInformationMessage(`Agent Map: ${name} is not on the disk, and the last commit has no text of it to show.`);
  } else if (last.kind === 'new') {
    await diff(documentOf(name), uri, `${name} (not in the last commit ↔ now)`);
  } else if (last.kind === 'same') {
    const open = 'Open File';
    if ((await vscode.window.showInformationMessage(`Nothing differs from the last commit in ${name}. Open the file?`, open)) === open) await openFile(uri);
  } else {
    await openFile(uri);
    const why = last.kind === 'binary' ? `${name} is binary or too large` : `no Git or no commit here, or Git ignores ${name}`;
    vscode.window.setStatusBarMessage(`Agent Map: nothing to compare, ${why}.`, STATUS_MS);
  }
}

const openFile = (uri: vscode.Uri) => vscode.commands.executeCommand('vscode.open', uri, { preview: true });
const diff = (left: vscode.Uri, right: vscode.Uri, title: string) => vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });

/** A new address each time, because VS Code keeps documents by address. It ends in the file name, for the syntax colors. */
function documentOf(name: string, text?: string): vscode.Uri {
  const docPath = `/${Date.now().toString(36)}-${++count}/${name}`;
  if (text === undefined) return vscode.Uri.from({ scheme: SCHEME, path: docPath, query: EMPTY });
  texts.set(docPath, text);
  if (texts.size > MOST_KEPT) texts.delete(texts.keys().next().value!); // the oldest
  return vscode.Uri.from({ scheme: SCHEME, path: docPath });
}
