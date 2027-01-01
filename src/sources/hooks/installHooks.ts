// "Agent Map: Install Hooks" / "Agent Map: Remove Hooks".
// Rule: show the exact change to the settings file as a diff and write only after the user confirms.
import * as vscode from 'vscode';
import { AGENT_MAP_DIR } from '../../model/exclude';
import {
  detectIndent,
  hasHooks,
  HOOK_SCRIPT_REL,
  stringify,
  withHooks,
  withoutHooks,
} from './settingsMerge';

const PREVIEW_SCHEME = 'agent-map-preview';
const previews = new Map<string, string>();
let providerRegistered = false;

const TARGETS = [
  {
    file: '.claude/settings.json',
    label: '.claude/settings.json',
    detail: 'Project settings, usually committed: everyone on the project gets the hook.',
  },
  {
    file: '.claude/settings.local.json',
    label: '.claude/settings.local.json',
    detail: 'Local settings, not committed: only you get the hook.',
  },
];

const GITIGNORE = '# Agent Map: local activity log, not for version control\nevents.jsonl*\n';

/** The settings file that has the hooks, if any. */
export async function hooksIn(folder: vscode.Uri): Promise<string | undefined> {
  for (const t of TARGETS) {
    const existing = await readSettings(vscode.Uri.joinPath(folder, t.file), true);
    if (existing && hasHooks(existing.json)) return t.file;
  }
  return undefined;
}

export async function installHooks(context: vscode.ExtensionContext): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return void vscode.window.showWarningMessage('Agent Map: open a folder first.');

  // Installed in both files would run the hook twice and log every event twice.
  const already = await hooksIn(folder.uri);
  if (already) {
    return void vscode.window.showInformationMessage(
      `Agent Map: recording is already on for ${folder.name} (${already}). Start a new Claude Code session there and send a prompt.`,
    );
  }

  const pick = await vscode.window.showQuickPick(TARGETS, {
    title: `Agent Map: record Claude Code in "${folder.name}" for whom?`,
  });
  if (!pick) return;

  const settingsUri = vscode.Uri.joinPath(folder.uri, pick.file);
  const current = await readSettings(settingsUri);
  if (!current) return;

  let proposed: string;
  try {
    proposed = stringify(withHooks(current.json), detectIndent(current.text));
  } catch (err) {
    return void vscode.window.showErrorMessage(`Agent Map: ${(err as Error).message}`);
  }

  const ok = await confirmDiff(
    context,
    pick.file,
    current.text,
    proposed,
    `Agent Map will write the change shown in the diff to ${pick.file}, and add ` +
      `${HOOK_SCRIPT_REL} (the hook script) and ${AGENT_MAP_DIR}/.gitignore. Continue?`,
    'Install',
  );
  if (!ok) return;
  if (!(await unchangedSince(settingsUri, current.text))) return;

  // Script first: settings must never point at a script that is not there yet.
  const dir = vscode.Uri.joinPath(folder.uri, AGENT_MAP_DIR);
  await vscode.workspace.fs.createDirectory(dir);
  const script = await vscode.workspace.fs.readFile(
    vscode.Uri.joinPath(context.extensionUri, 'resources', 'hook.cjs'),
  );
  await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, 'hook.cjs'), script);
  await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, '.gitignore'), Buffer.from(GITIGNORE));
  await vscode.workspace.fs.writeFile(settingsUri, Buffer.from(proposed));

  void vscode.window.showInformationMessage(
    'Agent Map: recording is on. Now start a new Claude Code session in this folder and send a prompt: ' +
      'hooks are loaded when a session starts.',
  );
}

export async function removeHooks(context: vscode.ExtensionContext): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return void vscode.window.showWarningMessage('Agent Map: open a folder first.');

  let found = false;
  for (const target of TARGETS) {
    const uri = vscode.Uri.joinPath(folder.uri, target.file);
    const current = await readSettings(uri, true);
    if (!current) found = true; // not readable, so nobody can say that there are none
    if (!current || current.text === '') continue;
    const proposed = stringify(withoutHooks(current.json), detectIndent(current.text));
    if (proposed === stringify(current.json, detectIndent(current.text))) continue;
    found = true;

    const ok = await confirmDiff(
      context,
      target.file,
      current.text,
      proposed,
      `Remove the Agent Map hooks from ${target.file} as shown in the diff? ` +
        `(${AGENT_MAP_DIR}/ with the hook script and activity log is left in place; delete it by hand if you like.)`,
      'Remove',
    );
    if (ok && (await unchangedSince(uri, current.text))) {
      await vscode.workspace.fs.writeFile(uri, Buffer.from(proposed));
      void vscode.window.showInformationMessage(`Agent Map: its hooks were removed from ${target.file}. Claude's work still shows on the map, unless you uncheck "Agent Map: Record Claude" in the settings.`);
    }
  }
  if (!found) void vscode.window.showInformationMessage(`Agent Map: no recording hooks are installed in ${folder.name}.`);
}

/** Read and parse a settings file. A missing file is `{}`; a broken one is an error, never overwritten. */
async function readSettings(
  uri: vscode.Uri,
  quiet = false,
): Promise<{ text: string; json: Record<string, unknown> } | undefined> {
  let text = '';
  try {
    text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
  } catch {
    return { text: '', json: {} };
  }
  try {
    const json = text.trim() ? JSON.parse(text) : {};
    if (typeof json !== 'object' || json === null || Array.isArray(json)) throw new Error('not an object');
    return { text, json };
  } catch {
    if (!quiet) {
      void vscode.window.showErrorMessage(
        `Agent Map: ${vscode.workspace.asRelativePath(uri)} is not valid JSON, so it was left untouched.`,
      );
    }
    return undefined;
  }
}

/** The file might have been edited while the confirmation was open. Then our diff is stale. */
async function unchangedSince(uri: vscode.Uri, text: string): Promise<boolean> {
  const now = await readSettings(uri, true);
  if (now && now.text === text) return true;
  void vscode.window.showWarningMessage(
    'Agent Map: the settings file changed while you were reviewing. Nothing was written; run the command again.',
  );
  return false;
}

async function confirmDiff(
  context: vscode.ExtensionContext,
  name: string,
  before: string,
  after: string,
  question: string,
  button: string,
): Promise<boolean> {
  if (!providerRegistered) {
    providerRegistered = true;
    context.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider(PREVIEW_SCHEME, {
        provideTextDocumentContent: (uri) => previews.get(uri.path) ?? '',
      }),
    );
  }
  // A fresh id per preview: VS Code caches virtual documents by URI.
  const id = Date.now().toString(36);
  const left = vscode.Uri.from({ scheme: PREVIEW_SCHEME, path: `/${id}/current/${name}` });
  const right = vscode.Uri.from({ scheme: PREVIEW_SCHEME, path: `/${id}/proposed/${name}` });
  previews.set(left.path, before);
  previews.set(right.path, after);

  await vscode.commands.executeCommand('vscode.diff', left, right, `${name}: current ↔ proposed by Agent Map`, {
    preview: true,
  });
  // Not modal: a modal dialog would block scrolling the diff we just asked the user to read.
  const answer = await vscode.window.showInformationMessage(question, button, 'Cancel');

  previews.delete(left.path);
  previews.delete(right.path);
  await closePreviewTabs();
  return answer === button;
}

async function closePreviewTabs(): Promise<void> {
  const tabs = vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .filter(
      (t) => t.input instanceof vscode.TabInputTextDiff && t.input.modified.scheme === PREVIEW_SCHEME,
    );
  if (tabs.length) await vscode.window.tabGroups.close(tabs);
}
