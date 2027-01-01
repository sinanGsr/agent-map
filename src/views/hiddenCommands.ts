// "Hide from Map" and friends: lets the user drop folders they don't care about (ios/, android/)
// from the floor. Stored per workspace in workspaceState; no settings file is touched.
import * as vscode from 'vscode';
import type { AgentService } from '../agentService';
import { addHidden } from '../model/hidden';

/** Right-click on the map passes the `data-vscode-context` object; the Explorer passes a Uri. */
interface MapContext {
  agentMapPath?: string;
  agentMapFolder?: string;
  /** The flow map knows file keys, not paths (webview/flow/cardMenu.ts). */
  agentMapKey?: string;
  agentMapFolderKey?: string;
}

export function registerHiddenCommands(service: AgentService, pathOf: (key: string) => string | undefined): vscode.Disposable {
  const elsewhere = () => void vscode.window.showInformationMessage('Agent Map can only hide files of the first workspace folder.');
  const hide = async (paths: (string | undefined)[]) => {
    const before = service.hidden();
    let next = before;
    for (const p of paths) if (p) next = addHidden(next, p);
    if (paths.every((p) => !p)) return elsewhere();
    const added = next.filter((h) => !before.includes(h));
    if (!added.length) return;
    await service.setHidden(next);
    const names = added.length > 3 ? `${added.slice(0, 3).join(', ')} and ${added.length - 3} more` : added.join(', ');
    if ((await vscode.window.showInformationMessage(`Hidden from the map: ${names}`, 'Undo')) !== 'Undo') return;
    // Only this step: more may have been hidden since. A hidden folder took the place of what was hidden inside it.
    const now = service.hidden();
    if (!added.some((h) => now.includes(h))) return; // shown again by other means: nothing is left to undo
    const kept = now.filter((h) => !added.includes(h));
    await service.setHidden([...new Set([...kept, ...before.filter((h) => !next.includes(h))])].sort());
  };
  const hideKey = (key: string) => {
    const p = pathOf(key);
    return p ? hide([p]) : elsewhere();
  };

  return vscode.Disposable.from(
    vscode.commands.registerCommand('agentMap.hideFromMap', (arg?: MapContext | vscode.Uri, all?: vscode.Uri[]) => {
      if (arg instanceof vscode.Uri) {
        // Explorer: may be a multi-selection.
        return hide((all?.length ? all : [arg]).map((u) => service.rel(u)));
      }
      return arg?.agentMapKey ? hideKey(arg.agentMapKey) : hide([arg?.agentMapPath]);
    }),
    vscode.commands.registerCommand('agentMap.hideFolderFromMap', (arg?: MapContext) =>
      arg?.agentMapFolderKey ? hideKey(arg.agentMapFolderKey) : hide([arg?.agentMapFolder]),
    ),
    vscode.commands.registerCommand('agentMap.manageHidden', async () => {
      const hidden = service.hidden();
      if (hidden.length === 0) {
        return void vscode.window.showInformationMessage(
          'Agent Map: nothing is hidden. Right-click a card on the map, or a folder in the Explorer, to hide it.',
        );
      }
      const picked = await vscode.window.showQuickPick(
        hidden.map((path) => ({ label: path, picked: true })),
        { canPickMany: true, title: 'Agent Map: hidden from the map (uncheck to show again)' },
      );
      if (picked) await service.setHidden(picked.map((p) => p.label));
    }),
    vscode.commands.registerCommand('agentMap.showAllHidden', () => service.setHidden([])),
  );
}
