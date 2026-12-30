// The Agent Map editor tab: database, backend and frontend as one diagram of how data flows.
import * as vscode from 'vscode';
import type { ChatService } from './chat/chatService';
import type { FlowService } from './flowService';
import type { FlowFromWebview, FlowGraph, FlowToWebview } from './shared/flow';
import type { FileState } from './shared/messages';
import { connectWithAi, linkFolder } from './views/flowCommands';

const ACTIVITY_DEBOUNCE_MS = 150;
const NEW_ISSUE = 'https://github.com/sinanGsr/agent-map/issues/new?title=Empty%20map%3A%20(framework%20or%20language)';

export class FlowPanel {
  private static current: FlowPanel | undefined;

  private static readonly visibleChanged = new vscode.EventEmitter<void>();
  static readonly onDidChangeVisible = FlowPanel.visibleChanged.event;
  static visible(): boolean {
    return !!FlowPanel.current?.panel.visible;
  }

  private readonly disposables: vscode.Disposable[] = [];
  private ready = false;
  private scanning = false;
  /** Something changed during a scan, or while the tab was hidden. */
  private stale = true;
  /** The graph the webview has. */
  private shown: FlowGraph | undefined;
  /** The webview says that the scan failed. Only a graph clears that. */
  private failed = false;
  /** The last activity message, to not send it twice. */
  private activity = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  /** Waiting to be shown until the webview has a graph. */
  private impactFile: string | undefined;

  /** The map took the whole editor area although there are other groups. */
  private tookAll = false;

  static show(context: vscode.ExtensionContext, service: FlowService, chat: ChatService, preserveFocus = false): void {
    if (FlowPanel.current) return FlowPanel.current.panel.reveal(undefined, preserveFocus);
    const panel = vscode.window.createWebviewPanel('agentMapFlow', 'Agent Map', { viewColumn: vscode.ViewColumn.Active, preserveFocus }, {
      enableScripts: true,
      retainContextWhenHidden: false, // torn down when hidden: zero cost in the background
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist'), vscode.Uri.joinPath(context.extensionUri, 'resources')],
    });
    FlowPanel.current = new FlowPanel(panel, context, service, chat);
    // The map and the chat need the width. Other groups are made narrow, not closed: a click brings them back.
    if (vscode.window.tabGroups.all.length > 1) {
      FlowPanel.current.tookAll = true;
      void vscode.commands.executeCommand('workbench.action.minimizeOtherEditors').then(undefined, () => {});
    }
  }

  /** Open the map and show which screens and routes depend on a file. */
  static showImpact(context: vscode.ExtensionContext, service: FlowService, chat: ChatService, uri: vscode.Uri): void {
    const file = service.keyFor(uri);
    if (!file) return void vscode.window.showInformationMessage('Agent Map: this file is not part of the map.');
    FlowPanel.show(context, service, chat);
    const p = FlowPanel.current!;
    p.impactFile = file;
    if (p.ready && !p.scanning) p.sendImpact(); // otherwise after the running scan
  }

  static refresh(): void {
    FlowPanel.current?.service.lookAtAll();
    FlowPanel.current?.markStale();
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    context: vscode.ExtensionContext,
    private readonly service: FlowService,
    private readonly chat: ChatService,
  ) {
    panel.webview.html = html(panel.webview, context.extensionUri);
    service.watch();
    this.disposables.push(
      panel.webview.onDidReceiveMessage((msg: FlowFromWebview) => this.onMessage(msg)),
      panel.onDidChangeViewState(() => {
        if (!panel.visible) this.ready = false; // it says 'ready' again when shown
        FlowPanel.visibleChanged.fire();
      }),
      chat.onDidPost((msg) => this.post(msg)),
      service.onDidChange(() => this.markStale()),
      service.agent.onDidChangeHidden(() => this.markStale()),
      service.agent.onDidChangeSets(() => {
        this.timer ??= setTimeout(() => {
          this.timer = undefined;
          this.sendActivity();
        }, ACTIVITY_DEBOUNCE_MS + (service.agent.selected()?.steps.length ?? 0) / 10); // the whole trail is sent each time
      }),
      panel.onDidDispose(() => this.dispose()),
    );
  }

  private onMessage(msg: FlowFromWebview): void {
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        this.shown = undefined;
        this.failed = false;
        this.activity = '';
        for (const m of this.chat.snapshot()) this.post(m);
        this.markStale(); // a fresh webview has nothing
        break;
      case 'open': {
        const uri = this.service.locate(msg.file);
        if (!uri) return;
        const at = new vscode.Position(Math.max(0, msg.line - 1), 0);
        // In a narrow group the file would push the map aside, so then it opens as a tab over the map.
        const viewColumn = this.tookAll ? this.panel.viewColumn : vscode.ViewColumn.One;
        void vscode.window
          .showTextDocument(uri, { viewColumn, preview: true, selection: new vscode.Range(at, at) })
          .then(undefined, () => void vscode.window.showWarningMessage(`Agent Map: could not open ${msg.file}.`));
        break;
      }
      case 'linkFolder':
        void linkFolder(this.service);
        break;
      case 'recordingSetting':
        void vscode.commands.executeCommand('workbench.action.openSettings', 'agentMap.recordClaude');
        break;
      case 'refresh':
        this.service.lookAtAll();
        this.markStale();
        break;
      case 'connectAi':
        void connectWithAi(this.service, (text) => this.post({ type: 'busy', text }));
        break;
      case 'reportProject':
        void vscode.env.openExternal(vscode.Uri.parse(NEW_ISSUE)); // nothing about the project goes along
        break;
      case 'clearAi':
        void this.service.setAiLinks([]);
        break;
      default:
        this.chat.handle(msg); // everything else is about the chat
        break;
    }
  }

  private markStale(): void {
    this.stale = true;
    void this.update();
  }

  private async update(): Promise<void> {
    if (this.scanning || !this.ready) return;
    this.scanning = true;
    try {
      while (this.stale && this.ready) {
        // A new webview first gets the graph of last time. Then the scan is in no hurry.
        if (!this.shown) {
          const last = await this.service.lastGraph();
          if (last) {
            this.sendGraph(last);
            await this.service.settled();
          }
          if (!this.ready) break; // hidden or closed meanwhile; still stale, so the next webview scans
        }
        this.stale = false;
        const graph = await this.service.scan();
        // The same object: nothing changed since the webview got it.
        if (graph !== this.shown || this.failed) this.sendGraph(graph);
        else this.sendActivity();
        this.sendImpact();
      }
    } catch (err) {
      // An agent goes on editing, and each edit scans again: one message is enough.
      if (!this.disposed && !this.failed) void vscode.window.showErrorMessage(`Agent Map: could not read the code. ${(err as Error).message}`);
      this.failed = true;
      this.post({ type: 'failed' });
    } finally {
      this.scanning = false;
    }
  }

  private sendGraph(graph: FlowGraph): void {
    this.post({ type: 'graph', graph, aiLinks: this.service.aiLinks().length });
    this.shown = graph;
    this.failed = false;
    this.activity = ''; // the new drawing has no colors yet
    this.sendActivity();
  }

  private sendImpact(): void {
    if (this.impactFile) this.post({ type: 'impactFile', file: this.impactFile });
    this.impactFile = undefined;
  }

  private sendActivity(): void {
    if (!this.ready) return; // a new webview gets it with the graph
    const recording = this.service.agent.recording();
    const a = this.service.agent.activity();
    const files: Record<string, FileState> = {};
    for (const [rel, f] of Object.entries(a.files)) {
      const key = this.service.keyOf(rel);
      if (key) files[key] = f.state;
    }
    const trail = a.trail.flatMap((s) => {
      const path = this.service.keyOf(s.path);
      return path ? [{ ...s, path }] : [];
    });
    const msg: FlowToWebview = { type: 'activity', label: a.label, running: a.running, files, latest: (a.latest && this.service.keyOf(a.latest)) ?? null, trail, recording };
    const text = JSON.stringify(msg);
    if (text === this.activity) return;
    this.activity = text;
    this.post(msg);
  }

  private post(msg: FlowToWebview): void {
    if (!this.disposed && this.ready) void this.panel.webview.postMessage(msg);
  }

  private dispose(): void {
    this.disposed = true;
    this.ready = false; // ends a running update()
    FlowPanel.current = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.disposables.forEach((d) => d.dispose());
    this.service.release();
    FlowPanel.visibleChanged.fire();
  }
}

function html(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const script = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'flow.js'));
  const styles = ['flow.css', 'chat.css', 'agent.css', 'closeup.css', 'review.css'].map((f) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', f)));
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  // style-src needs 'unsafe-inline' for element.style, which positions the cards.
  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; img-src data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${styles.map((s) => `<link rel="stylesheet" href="${s}">`).join('\n')}
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
