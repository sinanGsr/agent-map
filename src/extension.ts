import * as vscode from 'vscode';
import { AgentService } from './agentService';
import { registerChatAlert } from './chat/chatAlert';
import { ChatService } from './chat/chatService';
import { FlowPanel } from './flowPanel';
import { FlowService } from './flowService';
import { MapPanel } from './mapPanel';
import { lookInEditorExtension } from './sources/claudeCli';
import { installHooks, removeHooks } from './sources/hooks/installHooks';
import { registerChangeSetsView } from './views/changeSetsView';
import { registerCompare } from './views/compare';
import { registerHiddenCommands } from './views/hiddenCommands';

// Activated after the editor has finished starting (onStartupFinished), so it does not slow that down.
export function activate(context: vscode.ExtensionContext): void {
  lookInEditorExtension(() => vscode.extensions.getExtension('anthropic.claude-code')?.extensionPath);
  const folder = vscode.workspace.workspaceFolders?.[0];
  // Cheap to construct: it only sets up watchers and reads the tail of the event log (async).
  const service = folder ? new AgentService(folder, context.workspaceState) : undefined;
  if (service) context.subscriptions.push(service, registerChangeSetsView(service));

  const flow = service && new FlowService(context, service);
  if (service && flow) context.subscriptions.push(registerHiddenCommands(service, (key) => flow.pathOf(key)));
  // Outlives the panel, which is torn down when hidden. Starts Claude Code only on the first message.
  const chat = flow && new ChatService(context.workspaceState, flow);
  if (flow && chat) context.subscriptions.push(flow, chat, registerChatAlert(chat, FlowPanel));

  const needFolder = () => void vscode.window.showInformationMessage('Agent Map: open a folder first.');

  context.subscriptions.push(
    registerCompare(),
    vscode.commands.registerCommand('agentMap.open', () =>
      flow && chat ? FlowPanel.show(context, flow, chat) : needFolder(),
    ),
    vscode.commands.registerCommand('agentMap.impact', (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!flow || !chat) return needFolder();
      if (!target) return void vscode.window.showInformationMessage('Agent Map: open a file first.');
      FlowPanel.showImpact(context, flow, chat, target);
    }),
    // The earlier 3D constellation / 2D floor. Kept as a separate view.
    vscode.commands.registerCommand('agentMap.open3d', () =>
      service ? MapPanel.show(context, service) : needFolder(),
    ),
    vscode.commands.registerCommand('agentMap.refresh', () => {
      FlowPanel.refresh();
      MapPanel.refresh();
    }),
    vscode.commands.registerCommand('agentMap.installHooks', () => installHooks(context).finally(() => service?.chooseSource())),
    vscode.commands.registerCommand('agentMap.removeHooks', () => removeHooks(context).finally(() => service?.chooseSource())),
    vscode.commands.registerCommand('agentMap.selectChangeSet', (id: string) => {
      service?.select(id);
      if (flow && chat) FlowPanel.show(context, flow, chat); // the click promises to show it
    }),
  );

  // The map is there by default. The keyboard stays where it is: nobody asked for this tab just now.
  if (flow && chat && vscode.workspace.getConfiguration('agentMap').get('openOnStartup', true)) {
    FlowPanel.show(context, flow, chat, true);
  }
}

export function deactivate(): void {}
