import * as vscode from 'vscode';
import type { AgentService } from './agentService';
import type { HostToWebview, WebviewToHost } from './shared/messages';

/** Coalesce bursts of changes into one message per 150 ms. */
const DEBOUNCE_MS = 150;

/** The single Agent Map editor tab. */
export class MapPanel {
  private static current: MapPanel | undefined;

  private readonly disposables: vscode.Disposable[] = [];
  /** True between the webview's 'ready' and it being hidden (which destroys it). */
  private webviewReady = false;
  private dirtyFiles = false;
  private dirtyActivity = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  static show(context: vscode.ExtensionContext, service: AgentService): void {
    if (MapPanel.current) {
      MapPanel.current.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'agentMap',
      'Agent Map',
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: false, // webview is torn down when hidden: zero cost in the background
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
      },
    );
    MapPanel.current = new MapPanel(panel, context, service);
  }

  static refresh(): void {
    const p = MapPanel.current;
    if (p) void p.service.files.rescan().then(() => p.sendAll());
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly context: vscode.ExtensionContext,
    private readonly service: AgentService,
  ) {
    panel.webview.html = this.html();

    panel.webview.onDidReceiveMessage((msg: WebviewToHost) => this.onMessage(msg), undefined, this.disposables);
    panel.onDidChangeViewState(
      () => {
        // Hidden = webview destroyed. It sends 'ready' again when shown, and gets a full sync then.
        if (!panel.visible) this.webviewReady = false;
      },
      undefined,
      this.disposables,
    );
    vscode.window.onDidChangeActiveTextEditor(() => this.sendActive(), undefined, this.disposables);
    service.files.onDidChange(() => this.markDirty('files'), undefined, this.disposables);
    service.onDidChangeSets(() => this.markDirty('activity'), undefined, this.disposables);
    service.onDidChangeHidden(() => this.post({ type: 'hidden', paths: service.hidden() }), undefined, this.disposables);
    panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
  }

  private onMessage(msg: WebviewToHost): void {
    switch (msg.type) {
      case 'ready':
        void this.sendAll();
        break;
      case 'manageHidden':
        void vscode.commands.executeCommand('agentMap.manageHidden');
        break;
      case 'open': {
        const uri = vscode.Uri.joinPath(this.service.folder.uri, msg.path);
        void vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.One, preview: true });
        break;
      }
    }
  }

  /** Full state: on first load, after being hidden, and after Refresh. */
  private async sendAll(): Promise<void> {
    await this.service.files.ready();
    this.service.files.takeDelta(); // already contained in the full list
    this.dirtyFiles = this.dirtyActivity = false;
    this.webviewReady = true;
    this.post({ type: 'hidden', paths: this.service.hidden() });
    this.post({ type: 'files', files: this.service.files.all(), truncated: this.service.files.truncated });
    this.post({ type: 'activity', ...this.service.activity() });
    this.sendActive();
  }

  private markDirty(what: 'files' | 'activity'): void {
    if (what === 'files') this.dirtyFiles = true;
    else this.dirtyActivity = true;
    this.timer ??= setTimeout(() => this.flush(), DEBOUNCE_MS);
  }

  private flush(): void {
    this.timer = undefined;
    if (!this.webviewReady) {
      // Nothing to draw on. Drop the delta: the next 'ready' sends everything anyway.
      this.service.files.takeDelta();
      this.dirtyFiles = this.dirtyActivity = false;
      return;
    }
    if (this.dirtyFiles) {
      this.dirtyFiles = false;
      const delta = this.service.files.takeDelta();
      if (delta) this.post({ type: 'filesDelta', ...delta });
    }
    if (this.dirtyActivity) {
      this.dirtyActivity = false;
      // The colors of one change set are a few dozen entries: sending them whole is simpler than a diff.
      this.post({ type: 'activity', ...this.service.activity() });
    }
  }

  private sendActive(): void {
    const editor = vscode.window.activeTextEditor;
    const path = editor ? this.service.rel(editor.document.uri) ?? null : null;
    this.post({ type: 'active', path });
  }

  private post(msg: HostToWebview): void {
    void this.panel.webview.postMessage(msg);
  }

  private html(): string {
    const webview = this.panel.webview;
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.js'));
    const nonce = makeNonce();
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  /* Agent Map palette: one place for the canvases and the legend. Tuned per theme kind. */
  body { --am-read: #5aa9ff; --am-edited: #ff9f43; --am-created: #3ddc97; --am-deleted: #ff5c6c;
    --am-agent: #c084fc; --am-tile: rgba(150,150,165,0.28); }
  body.vscode-light { --am-read: #1f6feb; --am-edited: #e8790c; --am-created: #1a9f5f; --am-deleted: #d93645;
    --am-agent: #8b3fd9; --am-tile: rgba(90,90,110,0.22); }
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden;
    background: var(--vscode-editor-background); color: var(--vscode-foreground);
    font-family: var(--vscode-font-family); font-size: 12px; }
  #bar { position: absolute; top: 0; left: 0; right: 0; height: 28px; display: flex; align-items: center;
    gap: 10px; padding: 0 8px; border-bottom: 1px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground); white-space: nowrap; overflow: hidden; }
  #status { overflow: hidden; text-overflow: ellipsis; flex: 1 1 auto; min-width: 0; }
  #hidden { color: var(--vscode-textLink-foreground); text-decoration: none; flex: 0 0 auto; }
  #hidden:hover { text-decoration: underline; }
  button { font: inherit; color: var(--vscode-foreground); background: transparent; cursor: pointer;
    border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 1px 7px; height: 20px; }
  button:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground); }
  button:disabled { opacity: 0.4; cursor: default; }
  button.on { background: var(--vscode-button-background); color: var(--vscode-button-foreground);
    border-color: var(--vscode-button-background); }
  #modes { display: flex; flex: 0 0 auto; }
  #modes button:first-child { border-radius: 4px 0 0 4px; }
  #modes button:last-child { border-radius: 0 4px 4px 0; border-left: none; }
  #replay { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
  #play { width: 26px; padding: 0; }
  #scrub { width: 120px; accent-color: var(--am-agent); }
  #stepno { min-width: 74px; font-variant-numeric: tabular-nums; }
  #legend { display: flex; gap: 10px; flex: 0 0 auto; }
  #legend i { display: inline-block; width: 9px; height: 9px; margin-right: 4px; vertical-align: -1px; border-radius: 50%; }
  .read { background: var(--am-read); }
  .edited { background: var(--am-edited); }
  .created { background: var(--am-created); }
  .deleted { border: 1px dashed var(--am-deleted); box-sizing: border-box; }
  .agent { background: var(--am-agent); box-shadow: 0 0 6px var(--am-agent); }
  @media (max-width: 900px) { #legend { display: none; } }
  @media (max-width: 640px) { #scrub { width: 70px; } #stepno { display: none; } }
  #floor { position: absolute; top: 29px; left: 0; right: 0; bottom: 0; overflow: hidden; }
  /* A faint pool of light behind the graph: depth for free (the 3D canvas is transparent). */
  body[data-mode="3d"] #floor { background: radial-gradient(ellipse 70% 65% at 50% 48%,
    color-mix(in srgb, var(--vscode-editor-background) 92%, var(--am-agent) 8%) 0%,
    var(--vscode-editor-background) 75%); }
  body.vscode-light[data-mode="3d"] #floor { background: radial-gradient(ellipse 70% 65% at 50% 48%,
    color-mix(in srgb, var(--vscode-editor-background) 96%, var(--am-agent) 4%) 0%,
    var(--vscode-editor-background) 75%); }
  canvas { position: absolute; inset: 0; display: block; width: 100%; height: 100%; outline: none; }
  body[data-mode="3d"] #canvas { display: none; }
  body[data-mode="2d"] #canvas3d, body[data-mode="2d"] #labels, body[data-mode="2d"] #hint,
  body[data-mode="2d"] #follow { display: none; }
  #labels { position: absolute; inset: 0; pointer-events: none; }
  .lbl { position: absolute; left: 0; top: 0; display: flex; align-items: center; gap: 4px; white-space: nowrap;
    padding: 1px 7px 1px 2px; border-radius: 10px; font-size: 11px; line-height: 16px;
    background: color-mix(in srgb, var(--vscode-editor-background) 82%, transparent);
    border: 1px solid transparent; color: var(--vscode-foreground); will-change: transform; }
  .lbl b { min-width: 16px; height: 16px; border-radius: 8px; padding: 0 3px; box-sizing: border-box;
    display: flex; align-items: center; justify-content: center; font-size: 9.5px; color: #111; }
  .lbl i { font-style: normal; font-size: 10px; color: var(--vscode-descriptionForeground); }
  .lbl b:empty, .lbl i:empty { display: none; }
  .lbl.now { font-weight: 600; box-shadow: 0 0 14px color-mix(in srgb, var(--am-agent) 70%, transparent); }
  .lbl.folder { background: none; border: none; padding: 0; font-size: 10.5px; letter-spacing: 0.03em;
    color: var(--vscode-descriptionForeground);
    text-shadow: 0 0 3px var(--vscode-editor-background), 0 0 8px var(--vscode-editor-background); }
  #hint { position: absolute; left: 10px; bottom: 8px; pointer-events: none; font-size: 10.5px;
    color: var(--vscode-descriptionForeground); opacity: 0.7; }
  #tip { position: absolute; pointer-events: none; padding: 3px 6px; border-radius: 3px; display: none; z-index: 5;
    background: var(--vscode-editorHoverWidget-background); border: 1px solid var(--vscode-editorHoverWidget-border);
    white-space: nowrap; }
</style>
</head>
<body data-mode="3d">
  <div id="bar">
    <span id="modes"><button id="m3d" title="3D constellation">3D</button><button id="m2d" title="2D floor plan">2D</button></span>
    <span id="status">Scanning workspace…</span>
    <span id="replay" title="Replay this change set step by step (Space)">
      <button id="play" disabled>▶</button><input id="scrub" type="range" min="0" max="0" value="0" disabled><span id="stepno"></span>
    </span>
    <button id="follow" title="Camera follows the agent">Follow</button>
    <a id="hidden" href="#" title="Show hidden folders again" style="display:none"></a>
    <span id="legend"><span><i class="read"></i>read</span><span><i class="edited"></i>edited</span>
      <span><i class="created"></i>created</span><span><i class="deleted"></i>deleted</span><span><i class="agent"></i>agent</span></span>
  </div>
  <div id="floor">
    <canvas id="canvas"></canvas>
    <canvas id="canvas3d" tabindex="0"></canvas>
    <div id="labels"></div>
    <div id="hint">drag to orbit · shift-drag to pan · scroll to zoom · click a folder to fly in · F: frame the agent's files · Esc: overview · Space: replay</div>
  </div>
  <div id="tip"></div>
  <script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }

  private dispose(): void {
    MapPanel.current = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.disposables.forEach((d) => d.dispose());
  }
}

function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}
