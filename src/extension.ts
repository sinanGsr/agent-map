import * as vscode from 'vscode';
import { AgentService } from './agentService';
import { FlowPanel } from './flowPanel';
import { FlowService } from './flowService';
import { MapPanel } from './mapPanel';
import { installHooks, removeHooks } from './sources/hooks/installHooks';
import { registerChangeSetsView } from './views/changeSetsView';
import { registerHiddenCommands } from './views/hiddenCommands';

// Activated lazily: only when one of our commands runs or the Agent Map sidebar is opened.
export function activate(context: vscode.ExtensionContext): void {
  const folder = vscode.workspace.workspaceFolders?.[0];
  // Cheap to construct: it only sets up watchers and reads the tail of the event log (async).
  const service = folder ? new AgentService(folder, context.workspaceState) : undefined;
  if (service) context.subscriptions.push(service, registerChangeSetsView(service), registerHiddenCommands(service));

  const flow = service && new FlowService(context, service);
  if (flow) context.subscriptions.push(flow);

  const needFolder = () => void vscode.window.showInformationMessage('Agent Map: open a folder first.');

  context.subscriptions.push(
    vscode.commands.registerCommand('agentMap.open', () =>
      flow ? FlowPanel.show(context, flow) : needFolder(),
    ),
    vscode.commands.registerCommand('agentMap.impact', (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!flow) return needFolder();
      if (!target) return void vscode.window.showInformationMessage('Agent Map: open a file first.');
      FlowPanel.showImpact(context, flow, target);
    }),
    // The earlier 3D constellation / 2D floor. Kept as a separate view.
    vscode.commands.registerCommand('agentMap.open3d', () =>
      service ? MapPanel.show(context, service) : needFolder(),
    ),
    vscode.commands.registerCommand('agentMap.refresh', () => {
      FlowPanel.refresh();
      MapPanel.refresh();
    }),
    vscode.commands.registerCommand('agentMap.installHooks', () => installHooks(context).finally(() => FlowPanel.recordingChanged())),
    vscode.commands.registerCommand('agentMap.removeHooks', () => removeHooks(context).finally(() => FlowPanel.recordingChanged())),
    vscode.commands.registerCommand('agentMap.selectChangeSet', (id: string) => {
      service?.select(id);
      if (flow) FlowPanel.show(context, flow); // the click promises to show it
    }),
  );
}

export function deactivate(): void {}
