// "Hide from Map" and friends: lets the user drop folders they don't care about (ios/, android/)
// from the floor. Stored per workspace in workspaceState; no settings file is touched.
import * as vscode from 'vscode';
import type { AgentService } from '../agentService';
import { addHidden } from '../model/hidden';

/** Right-click on the map passes the `data-vscode-context` object; the Explorer passes a Uri. */
interface MapContext {
  agentMapPath?: string;
  agentMapFolder?: string;
}

export function registerHiddenCommands(service: AgentService): vscode.Disposable {
  const hide = async (paths: (string | undefined)[]) => {
    let next = service.hidden();
    for (const p of paths) if (p) next = addHidden(next, p);
    await service.setHidden(next);
  };

  return vscode.Disposable.from(
    vscode.commands.registerCommand('agentMap.hideFromMap', (arg?: MapContext | vscode.Uri, all?: vscode.Uri[]) => {
      if (arg instanceof vscode.Uri) {
        // Explorer: may be a multi-selection.
        return hide((all?.length ? all : [arg]).map((u) => service.rel(u)));
      }
      return hide([arg?.agentMapPath]);
    }),
    vscode.commands.registerCommand('agentMap.hideFolderFromMap', (arg?: MapContext) =>
      hide([arg?.agentMapFolder]),
    ),
    vscode.commands.registerCommand('agentMap.manageHidden', async () => {
      const hidden = service.hidden();
      if (hidden.length === 0) {
        return void vscode.window.showInformationMessage(
          'Agent Map: nothing is hidden. Right-click a folder in the Explorer and choose "Hide from Map".',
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
