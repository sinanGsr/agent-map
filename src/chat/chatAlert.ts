// The chat keeps working while the map is closed or behind another tab. Then nothing on the screen says so,
// and a question from Claude would wait forever. So: a status bar entry while it works, a message when it asks.
import * as vscode from 'vscode';
import type { ChatItem } from '../shared/chat';
import type { ChatService } from './chatService';

const OPEN = 'Show on Map';

export function registerChatAlert(chat: ChatService, map: { visible(): boolean; onDidChangeVisible: vscode.Event<void> }): vscode.Disposable {
  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
  bar.command = 'agentMap.open';
  /** Questions a message was shown for. */
  const told = new Set<string>();
  let busy = false;

  const update = () => {
    const { working, waiting } = chat.progress();
    if (map.visible() || !working) {
      // Nobody saw it end: say so once, without a message to click away.
      if (busy && !working && !map.visible()) vscode.window.setStatusBarMessage('$(check) Agent Map: Claude is done', 8000);
      busy = working;
      return bar.hide();
    }
    busy = true;
    bar.text = waiting ? '$(bell-dot) Claude needs your OK' : '$(sync~spin) Claude is working';
    bar.tooltip = waiting ? 'Agent Map: click to see the question and answer it' : 'Agent Map: click to watch or stop it';
    bar.backgroundColor = waiting ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    bar.show();
    if (waiting && !told.has(waiting.id)) {
      told.add(waiting.id);
      void vscode.window.showInformationMessage(textOf(waiting), OPEN).then((pick) => pick === OPEN && vscode.commands.executeCommand('agentMap.open'));
    }
  };

  return vscode.Disposable.from(
    bar,
    chat.onDidPost((msg) => {
      if (msg.type !== 'chatItem' && msg.type !== 'chatStatus' && msg.type !== 'chat') return;
      // Asked in plain sight: no message about it when the user then looks at the code to decide.
      const { waiting } = chat.progress();
      if (waiting && map.visible()) told.add(waiting.id);
      update();
    }),
    map.onDidChangeVisible(update),
  );
}

function textOf(p: Extract<ChatItem, { kind: 'permission' }>): string {
  if (p.questions?.length) return 'Claude has a question and waits for your answer.';
  if (p.tool === 'ExitPlanMode') return 'Claude has a plan and waits for your OK.';
  const detail = p.detail.length > 80 ? `${p.detail.slice(0, 79)}…` : p.detail;
  return `Claude waits for your OK: ${p.tool}${detail ? ` ${detail}` : ''}`;
}
