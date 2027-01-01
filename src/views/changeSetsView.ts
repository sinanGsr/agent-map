// Sidebar: change sets newest first, each expanding into its numbered trail.
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { AgentService } from '../agentService';
import { compareWithLastCommit } from './compare';
import { FS_TOOL, summarize, type Action, type ChangeSet, type Step } from '../model/changeSets';

type Node = { kind: 'set'; set: ChangeSet } | { kind: 'step'; set: ChangeSet; step: Step };

const MAX_SETS = 50;
const DEBOUNCE_MS = 150;

const ACTIONS: Record<Action, { verb: string; icon: string; color: string }> = {
  read: { verb: 'Read', icon: 'eye', color: 'charts.blue' },
  edit: { verb: 'Edited', icon: 'edit', color: 'charts.orange' },
  create: { verb: 'Created', icon: 'new-file', color: 'charts.green' },
  delete: { verb: 'Deleted', icon: 'trash', color: 'charts.red' },
};

class ChangeSetsProvider implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly service: AgentService) {}

  /** Many hook events arrive in bursts; redraw the tree at most every 150 ms, a long one less often. */
  refreshSoon(): void {
    // The shown set is open, and VS Code asks for all its steps again.
    const steps = this.service.selected()?.steps.length ?? 0;
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.changed.fire();
    }, DEBOUNCE_MS + steps / 2);
  }

  getChildren(node?: Node): Node[] {
    if (!node) {
      return this.service.store.sets
        .slice(-MAX_SETS)
        .reverse()
        .map((set) => ({ kind: 'set', set }));
    }
    if (node.kind === 'set') return node.set.steps.map((step) => ({ kind: 'step', set: node.set, step }));
    return [];
  }

  getTreeItem(node: Node): vscode.TreeItem {
    return node.kind === 'set' ? this.setItem(node.set) : this.stepItem(node.set, node.step);
  }

  private setItem(set: ChangeSet): vscode.TreeItem {
    const shown = this.service.selected() === set;
    const running = this.service.isRunning(set);
    // Highlight the whole label of the set that is colored on the floor.
    const item = new vscode.TreeItem(
      shown ? { label: set.label, highlights: [[0, set.label.length]] } : set.label,
      running || shown ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
    );
    // Stable ids keep expand/collapse state across refreshes.
    item.id = set.id;
    item.description = summarize(set);
    item.iconPath = new vscode.ThemeIcon(running ? 'circle-filled' : 'history');
    const tip = new vscode.MarkdownString();
    tip.appendText(set.prompt || set.label);
    tip.appendMarkdown(
      `\n\n${new Date(set.startedAt).toLocaleString()} · ${set.steps.length} steps` +
        (running ? ' · Claude is working' : '') +
        (shown ? ' · shown on the map' : ' · click to show on the map'),
    );
    item.tooltip = tip;
    item.command = { command: 'agentMap.selectChangeSet', title: 'Show on map', arguments: [set.id] };
    return item;
  }

  private stepItem(set: ChangeSet, step: Step): vscode.TreeItem {
    const a = ACTIONS[step.action];
    const item = new vscode.TreeItem(`${step.n}. ${a.verb} ${path.posix.basename(step.path)}`);
    item.id = `${set.id}:${step.n}`;
    const lines = step.added || step.removed ? `+${step.added} −${step.removed}  ` : '';
    item.description = lines + path.posix.dirname(step.path).replace(/^\.$/, '');
    item.iconPath = new vscode.ThemeIcon(a.icon, new vscode.ThemeColor(a.color));
    item.tooltip =
      `${a.verb} ${step.path}\n${new Date(step.ts).toLocaleTimeString()}` +
      (step.tool === FS_TOOL ? ' · seen by the file watcher (Bash, a generator or a formatter)' : ` · ${step.tool}`);
    // Shows the "Compare with Last Commit" button. A click still opens the file itself.
    if (step.action !== 'read') item.contextValue = 'changedStep';
    if (step.action !== 'delete') {
      const uri = vscode.Uri.joinPath(this.service.folder.uri, step.path);
      item.command = { command: 'vscode.open', title: 'Open', arguments: [uri, { preview: true }] };
    }
    return item;
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.changed.dispose();
  }
}

export function registerChangeSetsView(service: AgentService): vscode.Disposable {
  const provider = new ChangeSetsProvider(service);
  const view = vscode.window.createTreeView('agentMap.changeSets', { treeDataProvider: provider });
  return vscode.Disposable.from(
    provider,
    view,
    vscode.commands.registerCommand('agentMap.compareStep', (node?: Node) => {
      if (node?.kind === 'step') return compareWithLastCommit(vscode.Uri.joinPath(service.folder.uri, node.step.path));
    }),
    service.onDidChangeSets(() => provider.refreshSoon()),
  );
}
