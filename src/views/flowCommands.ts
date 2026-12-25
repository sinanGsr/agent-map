// Commands of the flow map that talk to the user: linking a folder, and connecting with their AI.
import * as vscode from 'vscode';
import { buildPrompt, openQuestions, parseAnswer } from '../flow/aiLinks';
import type { FlowService } from '../flowService';
import { askClaude } from '../sources/claudeCli';

export async function linkFolder(service: FlowService): Promise<void> {
  const linked = service.linked();
  if (linked.length) {
    const items = [
      { label: '$(add) Link another folder…', dir: '' },
      ...linked.map((dir) => ({ label: `$(close) Unlink ${dir.split(/[\\/]/).pop()}`, description: dir, dir })),
    ];
    const pick = await vscode.window.showQuickPick(items, { title: 'Agent Map: linked folders' });
    if (!pick) return;
    if (pick.dir) return service.setLinked(linked.filter((d) => d !== pick.dir));
  }
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true, canSelectFiles: false, canSelectMany: true,
    openLabel: 'Link to map',
    title: 'Choose the backend (or frontend) folder that belongs to this project. It is only read.',
    defaultUri: vscode.Uri.joinPath(service.agent.folder.uri, '..'),
  });
  if (picked) await service.setLinked([...linked, ...picked.map((u) => u.fsPath)]);
}

export async function connectWithAi(service: FlowService, busy: (text: string | null) => void): Promise<void> {
  const graph = service.codeGraph();
  if (!graph) return;
  const q = openQuestions(graph);
  if (!graph.nodes.some((n) => n.kind === 'endpoint' || n.kind === 'table')) {
    const pick = await vscode.window.showInformationMessage('Agent Map: no backend or database was found, so there is nothing to connect to yet.', 'Link Folder…');
    return pick ? linkFolder(service) : undefined;
  }
  if (q.missing.length + q.bare.length + q.uncalled.length + q.noData.length === 0) {
    return void vscode.window.showInformationMessage('Agent Map: everything is already connected.');
  }

  const roots = service.roots();
  const open = `${q.missing.length} calls without a route, ${q.uncalled.length} routes nobody calls, ${q.bare.length} screens without data`;
  const pick = await vscode.window.showQuickPick(
    [
      { id: 'claude', label: '$(sparkle) Ask my Claude Code', detail: 'Runs your installed Claude Code once, read-only. It uses your plan and can take a few minutes.' },
      { id: 'copy', label: '$(copy) Copy the question for another AI', detail: 'For Cursor, Copilot, ChatGPT or a teammate who has the backend.' },
      { id: 'paste', label: "$(clippy) Paste an AI's answer", detail: 'Reads the answer from the clipboard.' },
    ],
    { title: `Agent Map: find missing links (${open})` },
  );
  if (!pick) return;

  if (pick.id === 'copy') {
    await vscode.env.clipboard.writeText(buildPrompt(graph, roots));
    return void vscode.window.showInformationMessage('Agent Map: question copied. Copy the AI\'s answer, then choose "Find missing links" > "Paste an AI\'s answer".');
  }
  if (pick.id === 'paste') return save(service, await vscode.env.clipboard.readText());

  const ok = await vscode.window.showWarningMessage(
    'Let your Claude Code read this code?',
    {
      modal: true,
      detail:
        `Folders:\n${roots.map((r) => `• ${r.dir}`).join('\n')}\n\n` +
        'Claude gets the names of screens, routes and tables, and may open files in these folders to check a link. What it reads is sent to Anthropic through your account, as in any Claude Code session. It cannot change files or run commands.',
    },
    'Ask Claude',
  );
  if (ok !== 'Ask Claude') return;

  const abort = new AbortController();
  busy('Your Claude is reading the code…');
  try {
    const answer = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Agent Map: Claude is connecting frontend and backend', cancellable: true },
      (_progress, token) => {
        token.onCancellationRequested(() => abort.abort());
        return askClaude(buildPrompt(graph, roots), roots.map((r) => r.dir), abort.signal);
      },
    );
    await save(service, answer);
  } catch (err) {
    if (!abort.signal.aborted) void vscode.window.showErrorMessage(`Agent Map: Claude could not connect the map. ${(err as Error).message}`);
  } finally {
    busy(null);
  }
}

async function save(service: FlowService, answer: string): Promise<void> {
  const graph = service.codeGraph();
  if (!graph) return;
  try {
    const { links, rejected } = parseAnswer(answer, graph);
    // Keep earlier suggestions; a new answer for the same pair wins.
    const merged = new Map([...service.aiLinks(), ...links].map((l) => [`${l.from}\n${l.to}`, l]));
    await service.setAiLinks([...merged.values()]);
    void vscode.window.showInformationMessage(
      `Agent Map: ${links.length} links added${rejected ? `, ${rejected} ignored (unknown or not allowed)` : ''}. They are drawn dashed: click one end to see the reason.`,
    );
  } catch (err) {
    void vscode.window.showErrorMessage(`Agent Map: could not use the answer: ${(err as Error).message}.`);
  }
}
