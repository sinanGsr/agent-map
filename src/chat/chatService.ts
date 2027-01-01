// The conversation next to the map. The text goes unchanged to the user's own Claude Code, and what that
// reports becomes chat entries, cursor steps and steps of the change set. Agent Map itself changes a file in
// one case only: the user discards a change of Claude, or takes that back (changes.ts decides, `changeHost` writes).
// Lives as long as the extension, because the webview is torn down whenever its tab is hidden.
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { FlowService } from '../flowService';
import { toProjectRelative } from '../model/events';
import { isExcluded } from '../model/exclude';
import type { ChatFromWebview, ChatImage, ChatInfo, ChatItem, ChatMode, ChatStatus, ChatToWebview, ChatUsage } from '../shared/chat';
import { claudeIdentity, findClaude, knowsOption } from '../sources/claudeCli';
import { hooksIn } from '../sources/hooks/installHooks';
import { Changes, stateOf, TEXT_MAX, TOO_LARGE, UNREADABLE, type ChangeHost, type FileState } from './changes';
import { Baseline } from './commandFiles';
import { CommandSteps, type Command } from './commandSteps';
import { EditorLink, realPath } from './editorLink';
import { loadChat, pastChats } from './history';
import { parseApplied, parseContext, parseInfo, parseUsage } from './info';
import { PONYTAIL } from './ponytail';
import { Protocol, type ProtocolEvent } from './protocol';
import { ChatSession, type SessionOptions } from './session';
import type { ToolEnv } from './toolFacts';

/** Tools that can change any file without saying which. */
const COMMANDS = /^(Bash|PowerShell$|mcp__)/;
/** Commands come in quick succession: one look at the files for all of them. */
const LOOK_MS = 300;
/** A command that runs is looked after as well, so that the map shows its first change and not only the last. */
const LOOK_MOST_MS = 10_000;
/** When its agents are done, Claude goes on at once. If it does not in this time, it was the end. */
const WAKE_MS = 2500;
/** In a huge repository Git may take long. Then the message goes out, and this turn's commands are not listed. */
const BASELINE_MS = 3000;
/** The editor writes a file a moment before it says so. */
const SAVE_MS = 1000;

/** "2": asked again when auto mode became the default, because the first question did not mention it. */
const CONFIRMED_KEY = 'agentMap.chat.confirmedFolders2';
const MODE_KEY = 'agentMap.chat.mode';
const MODEL_KEY = 'agentMap.chat.model';
const EFFORT_KEY = 'agentMap.chat.effort';
const PONYTAIL_KEY = 'agentMap.chat.ponytail';
/** Models and commands of last time, so the menus are filled before Claude Code has started. */
const INFO_KEY = 'agentMap.chat.info';
const APPLIED_KEY = 'agentMap.chat.applied';
/** The Claude Code those two came from. A newer one may have other models. */
const ASKED_KEY = 'agentMap.chat.askedClaude';
const MAX_ITEMS = 500;
/** A word at a time would be a message per word. Each one carries the whole text so far, so a long text goes
    out less often: 50 ms at first, 125 ms at 30,000 characters. */
export const streamPause = (length: number) => Math.min(400, 50 + length / 400);
/** After Stop, how long Claude Code gets to end the turn itself. */
const STOP_MS = 3000;
/** Without a message for this long the process is ended; the next message continues the conversation. */
const IDLE_MS = 5 * 60_000;
const READ_MAX = 1024 * 1024;
/** One name for the whole conversation: the real session id is not known when the first prompt is sent. */
const CHANGE_SET_SESSION = 'agent-map-chat';

/** Claude Code's names -> ours. */
const CLI_MODES: Record<string, ChatMode> = { default: 'ask', acceptEdits: 'acceptEdits', plan: 'plan', auto: 'auto' };

export class ChatService implements vscode.Disposable {
  private items: ChatItem[] = [];
  private mode: ChatMode;
  private model: string;
  private effort: string;
  private ponytail: boolean;
  private info: ChatInfo | null;
  private applied: ChatStatus['applied'];
  private context: number | undefined;
  private usage: ChatUsage = {};
  /** Our questions to Claude Code that are still open, by request id. */
  private readonly asked = new Map<string, (data: unknown) => void>();
  private readonly editor: EditorLink;
  /** Outlives "New chat": the files are still changed. */
  private readonly changes: Changes;
  /** The files as they were at the user's message, to find what commands change. */
  private baseline: Baseline | undefined;
  /** When commands ran since then, by tool id. */
  private readonly commands = new Map<string, Command>();
  /** What they change, for the cursor and the close-up. */
  private readonly commandSteps: CommandSteps;
  /** Grows while a command runs on and on: the tests of a project may take many minutes. */
  private pause = LOOK_MS;
  private lookAt = 0;
  /** Files the user saved in the editor since then, and when. */
  private readonly saves = new Map<string, number>();
  private readonly saving: vscode.Disposable;
  private lookTimer: ReturnType<typeof setTimeout> | undefined;
  /** Looks never overlap. */
  private looking: Promise<void> = Promise.resolve();
  private chats = 0;
  private protocol: Protocol;
  private session: ChatSession | undefined;
  /** What the running process was started with. If that changed, it is replaced before the next message. */
  private launched = '';
  /** Claude Code's id of the conversation, to continue it in a new process. */
  private resumeId: string | undefined;
  /** The running process has reported its session, so the id is good. */
  private confirmedId = false;
  private restartWhenIdle = false;
  /** Messages the user sent, but stopped before Claude read them. */
  private readonly dropped = new Map<string, string>();
  private modeRequest: string | undefined;
  /** The hooks report this process to the change sets, so we must not. Fixed while the process lives. */
  private hooked = false;
  /** Sending has waits in it (the confirmation, the settings file). One after the other keeps the order. */
  private sending: Promise<void> = Promise.resolve();
  private realDirs: { real: string; dir: string }[] = [];

  private delayed: ChatItem | undefined;
  private streamTimer: ReturnType<typeof setTimeout> | undefined;
  private stopTimer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private wakeTimer: ReturnType<typeof setTimeout> | undefined;
  private lastStatus = '';

  private readonly posted = new vscode.EventEmitter<ChatToWebview>();
  readonly onDidPost = this.posted.event;

  constructor(
    private readonly state: vscode.Memento,
    private readonly flow: FlowService,
  ) {
    this.protocol = this.newProtocol();
    this.changes = new Changes(this.changeHost());
    this.commandSteps = new CommandSteps(this.toolEnv().fileKey);
    this.saving = vscode.workspace.onDidSaveTextDocument((d) => d.uri.scheme === 'file' && this.saves.set(d.uri.fsPath, Date.now()));
    this.mode = state.get<ChatMode>(MODE_KEY, 'auto');
    this.model = state.get(MODEL_KEY, '');
    this.effort = state.get(EFFORT_KEY, '');
    this.ponytail = state.get(PONYTAIL_KEY, false);
    const same = state.get(ASKED_KEY) === claudeIdentity();
    this.info = same ? state.get<ChatInfo | null>(INFO_KEY, null) : null;
    this.applied = same ? state.get<ChatStatus['applied']>(APPLIED_KEY) : undefined;
    this.editor = new EditorLink(flow, (msg) => this.posted.fire(msg));
  }

  /** Everything a webview needs that was just (re)loaded. */
  snapshot(): ChatToWebview[] {
    const step = this.protocol.currentStep();
    const { agents, steps } = this.protocol.currentAgents();
    return [
      { type: 'chat', items: this.items, status: this.status() },
      { type: 'chatAgents', agents },
      ...[...(step ? [step] : []), ...steps].map((s) => ({ type: 'agentStep' as const, step: s })),
      { type: 'chatInfo', info: this.info },
      { type: 'chatUsage', usage: this.usage },
      this.editor.active(),
      this.changes.message(),
    ];
  }

  /** For whoever shows the chat's state outside of the map. */
  progress(): { working: boolean; waiting?: Extract<ChatItem, { kind: 'permission' }> } {
    const waiting = this.items.find((i): i is Extract<ChatItem, { kind: 'permission' }> => i.kind === 'permission' && i.status === 'waiting');
    return { working: this.protocol.busy, waiting };
  }

  handle(msg: ChatFromWebview): void {
    switch (msg.type) {
      case 'chatSend': {
        const chat = this.chats;
        this.queue(() => this.send(msg.text, msg.images ?? [], chat), (err) => `Could not send the message. ${err}\n\n${msg.text}`);
        break;
      }
      case 'chatModel':
        this.setModel(msg.model);
        break;
      case 'chatEffort':
        this.setEffort(msg.effort);
        break;
      case 'chatPonytail':
        this.ponytail = msg.on;
        void this.state.update(PONYTAIL_KEY, msg.on);
        this.postStatus();
        break;
      case 'chatInfo': {
        const chat = this.chats;
        if (msg.quiet && !(vscode.workspace.isTrusted && this.agreed(this.dirs()))) break;
        if (!this.session) this.queue(() => this.warmUp(chat), (err) => `Could not ask Claude Code for its models. ${err}`);
        break;
      }
      case 'chatPast':
        void pastChats(this.home()).then((chats) => this.posted.fire({ type: 'chatPast', chats }));
        break;
      case 'chatResume':
        this.queue(() => this.resume(msg.id), (err) => `Could not open that conversation. ${err}`);
        break;
      case 'chatFiles':
        void this.editor.search(msg.query);
        break;
      case 'chatAttach':
        void this.editor.attach().catch((err: Error) => this.notice('error', `Could not attach the file. ${err.message}`));
        break;
      case 'chatDropped':
        void this.editor.dropped(msg.uris).catch((err: Error) => this.notice('error', `Could not attach the file. ${err.message}`));
        break;
      case 'chatTerminal':
        this.terminal();
        break;
      case 'chatStop':
        this.stop();
        break;
      case 'chatNew':
        this.reset();
        break;
      case 'chatMode':
        this.setMode(msg.mode);
        break;
      case 'chatAnswer':
        this.apply(this.protocol.answer(msg.id, msg.allow, msg.answers));
        break;
      case 'chatChangeShow':
        this.changes.show(msg.id);
        break;
      case 'chatChangeKeep':
        this.changes.keep(msg.ids);
        break;
      case 'chatChangeDiscard':
        // One after the other with sending: Claude must not start in the middle of it.
        this.queue(() => this.discard(msg.ids), (err) => `Could not discard the changes. ${err}`);
        break;
    }
  }

  // --- sending ---

  private queue(run: () => Promise<void>, failed: (err: string) => string): void {
    this.sending = this.sending.then(run).catch((err: Error) => this.notice('error', failed(err.message)));
  }

  private async send(text: string, images: ChatImage[], chat: number): Promise<void> {
    if (!text.trim() && !images.length) return;
    const dirs = this.dirs();
    if (!(await this.confirm(dirs, `Not sent:\n\n${text}`))) return;
    await this.noteFiles(dirs); // before Claude hears of it, so that it cannot have changed anything yet
    if (!(await this.ensure(dirs, chat))) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const id = randomUUID();
    this.apply(this.protocol.sent(id, text, images.length));
    this.session?.say(id, text, images); // during a turn as well: Claude Code queues it or takes it in
  }

  /** Start Claude Code without a message, to learn its models and commands. Uses no tokens. */
  private async warmUp(chat: number): Promise<void> {
    const dirs = this.dirs();
    if (this.session || !(await this.confirm(dirs, 'The models and commands come from your Claude Code. Open the menu again to start it.'))) return;
    if (await this.ensure(dirs, chat)) this.idleSoon();
  }

  /** A process that fits the current folders, hooks and choices. False: the conversation was replaced meanwhile. */
  private async ensure(dirs: string[], chat: number): Promise<boolean> {
    if (!this.protocol.busy || !this.session) {
      const hooked = !!(await hooksIn(this.flow.agent.folder.uri));
      await this.flow.agent.chooseSource(); // the settings file may have been edited by hand: both must see the same
      const { ponytail } = this;
      const keepsRules = ponytail && (await knowsOption('--system-prompt-snapshot'));
      if (chat !== this.chats) return false; // "New chat" in the meantime
      // Hooks, folders and rules are read when Claude Code starts, so a change of them needs a new process.
      const launch = JSON.stringify([dirs, hooked, ponytail]);
      if (this.session && (this.launched !== launch || this.restartWhenIdle)) this.endSession();
      if (!this.session) this.start(dirs, hooked, launch, ponytail ? { rules: PONYTAIL, keepsRules } : {});
    }
    return true;
  }

  /** The agent's folder first: that is where Claude Code runs. */
  private dirs(): string[] {
    const main = this.flow.agent.folder.uri.fsPath;
    return [main, ...this.flow.roots().map((r) => r.dir).filter((d) => d !== main)];
  }

  private agreed(dirs: string[]): boolean {
    const known = this.state.get<string[]>(CONFIRMED_KEY, []);
    return dirs.every((d) => known.includes(d));
  }

  /** `otherwise`: shown when the user says no. */
  private async confirm(dirs: string[], otherwise: string): Promise<boolean> {
    if (!vscode.workspace.isTrusted) {
      this.notice('error', `Claude Code does not run in a folder you have not trusted. ${otherwise}`);
      return false;
    }
    if (this.agreed(dirs)) return true;
    const ok = await vscode.window.showWarningMessage(
      'Let your Claude Code work in this project?',
      {
        modal: true,
        detail:
          `Folders:\n${dirs.map((d) => `• ${d}`).join('\n')}\n\n` +
          'Agent Map starts the Claude Code installed on this computer, with your account, settings and permissions. ' +
          'It may read and change files and run commands there, and it uses your Claude plan. Agent Map only passes on what you type and shows what Claude does.' +
          (this.mode === 'auto' ? '\n\nThe chat is in auto mode: Claude edits files and runs commands without asking you each time, and Claude Code itself checks for risky ones. To approve each step yourself, choose "Ask before edits" under the text box.' : ''),
      },
      'Start Claude Code',
    );
    if (ok !== 'Start Claude Code') {
      this.notice('info', otherwise);
      return false;
    }
    await this.state.update(CONFIRMED_KEY, dirs);
    return true;
  }

  // --- what commands change ---

  private async noteFiles(dirs: string[]): Promise<void> {
    if (this.protocol.busy) return; // this message joins the running turn
    clearTimeout(this.lookTimer);
    this.lookTimer = undefined;
    await this.looking; // the last turn is still being compared with the old state
    this.baseline = undefined;
    this.commands.clear();
    this.saves.clear();
    this.changes.baseline();
    this.commandSteps.reset();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), BASELINE_MS)));
    this.baseline = await Promise.race([Baseline.take(dirs, readState), late]);
    clearTimeout(timer);
  }

  /** `again`: nothing ended, but a command still runs. */
  private lookSoon(again = false): void {
    if (!this.baseline) return;
    this.pause = again ? Math.min(LOOK_MOST_MS, this.pause * 1.5) : LOOK_MS;
    // A long pause must not hold back what has just ended.
    const at = Date.now() + this.pause;
    if (this.lookTimer && this.lookAt <= at) return;
    clearTimeout(this.lookTimer);
    this.lookAt = at;
    this.lookTimer = setTimeout(() => this.look(), this.pause);
  }

  private look(last = false): void {
    clearTimeout(this.lookTimer);
    this.lookTimer = undefined;
    const { baseline } = this;
    if (!baseline || !this.commands.size) return;
    const spans = [...this.commands.values()].map((s) => ({ ...s }));
    this.looking = this.looking.then(async () => {
      const found = await baseline.touched(spans);
      if (baseline !== this.baseline) return;
      if (typeof found === 'number') {
        if (last) this.notice('info', `Commands changed ${found.toLocaleString('en')} files. That is too many to list here for keep or discard: use Git to look through them.`);
        return;
      }
      const written = [];
      for (const { abs, before, at } of found) {
        const saved = this.saves.get(abs);
        // The user was the last to write it. What Claude may have done before that cannot be told apart.
        if (saved !== undefined && at !== undefined && Math.abs(saved - at) < SAVE_MS) continue;
        this.changes.command(abs, before, saved !== undefined);
        written.push({ abs, before, at, now: readState(abs) });
      }
      if (!this.protocol.busy) return; // after "Done" the cursor must not start again
      for (const step of this.commandSteps.take(written, spans)) this.posted.fire({ type: 'agentStep', step });
      if (!last && !this.lookTimer && [...this.commands.values()].some((s) => s.to === Infinity)) this.lookSoon(true);
    }).catch((err: Error) => console.error('Agent Map: could not compare the files', err));
  }

  // --- keep or discard ---

  private async discard(ids: string[]): Promise<void> {
    const done = await this.changes.discard(ids);
    if (!done) return;
    const what = done.names.length === 1 ? done.names[0] : `${done.names.length} files`;
    // Not awaited: the message may stay for a long time, and the chat goes on.
    void vscode.window.showInformationMessage(`Discarded the changes in ${what}`, 'Undo').then((answer) => {
      if (answer === 'Undo') this.queue(() => done.undo(), (err) => `Could not undo. ${err}`);
    });
  }

  private changeHost(): ChangeHost {
    const env = this.toolEnv();
    return {
      read: readState,
      write: async (abs, bytes, runs) => {
        await vscode.workspace.fs.writeFile(vscode.Uri.file(abs), bytes);
        if (runs) chmodSync(abs, statSync(abs).mode | 0o111);
      },
      trash: async (abs) => vscode.workspace.fs.delete(vscode.Uri.file(abs), { useTrash: true }),
      dirty: (abs) => {
        const real = realPath(abs);
        const open = [...vscode.workspace.textDocuments, ...vscode.workspace.notebookDocuments];
        return open.some((d) => d.isDirty && d.uri.scheme === 'file' && (d.uri.fsPath === abs || realPath(d.uri.fsPath) === real));
      },
      busy: () => this.protocol.busy,
      confirm: async (names) => {
        const ok = await vscode.window.showWarningMessage(
          names.length === 1 ? `${names[0]} was changed after Claude's edit.` : `${names.length} files were changed after Claude's edits.`,
          { modal: true, detail: `${names.length === 1 ? '' : `${names.map((n) => `• ${n}`).join('\n')}\n\n`}Discarding puts back the text from before Claude. The later changes are lost as well.` },
          'Discard anyway',
        );
        return ok === 'Discard anyway';
      },
      resolve: env.resolve,
      name: env.shortPath,
      file: env.fileKey,
      notice: (text) => this.notice('info', text),
      post: (msg) => this.posted.fire(msg),
    };
  }

  // --- the process ---

  private start(dirs: string[], hooked: boolean, launch: string, rules: Pick<SessionOptions, 'rules' | 'keepsRules'>): void {
    this.launched = launch;
    this.hooked = hooked;
    this.confirmedId = false;
    this.restartWhenIdle = false;
    this.modeRequest = undefined;
    this.realDirs = dirs.map((dir) => ({ real: realPath(dir), dir }));
    const claude = claudeIdentity(); // now: it may be updated before the answer comes
    this.session = new ChatSession({
      dirs,
      mode: this.mode,
      model: this.model,
      effort: this.effort,
      ...rules,
      resume: this.resumeId,
      onLine: (line) => {
        this.apply(this.protocol.line(line));
        // Also output outside a turn (a background task) shows that the process is in use.
        if (!this.protocol.busy) this.idleSoon();
        else if (this.idleTimer) { // a background task woke Claude up: ended now, the work would be lost
          clearTimeout(this.idleTimer);
          this.idleTimer = undefined;
        }
      },
      onExit: (error, notFound) => this.exited(error, notFound),
    });
    this.ask('initialize', {}, (data) => {
      const info = parseInfo(data);
      if (!info) return;
      this.info = info;
      void this.state.update(INFO_KEY, info);
      void this.state.update(ASKED_KEY, claude);
      this.posted.fire({ type: 'chatInfo', info });
    });
    this.askApplied();
    this.askUsage();
  }

  /** A question to Claude Code itself, not to the model. An older version that does not know it is no problem. */
  private ask(subtype: string, fields: object, done: (data: unknown) => void): void {
    if (this.session) this.asked.set(this.session.control(subtype, fields), done);
  }

  /** Claude Code looks it up itself. No message to the model, so it costs nothing. */
  private askUsage(): void {
    this.ask('get_usage', { skip_behaviors: true }, (data) => this.setUsage(parseUsage(data)));
  }

  private setUsage(usage: ChatUsage | undefined): void {
    if (!usage || JSON.stringify(usage) === JSON.stringify(this.usage)) return;
    this.usage = usage;
    this.posted.fire({ type: 'chatUsage', usage });
  }

  private askApplied(): void {
    this.ask('get_settings', {}, (data) => {
      this.applied = parseApplied(data) ?? this.applied;
      void this.state.update(APPLIED_KEY, this.applied);
      this.postStatus();
    });
  }

  private exited(error: string | undefined, notFound: boolean): void {
    this.session = undefined;
    this.asked.clear();
    // It never got as far as its session: do not try to continue the same broken one forever.
    if (!this.confirmedId && !notFound) this.resumeId = undefined;
    const { busy, stopping } = this.protocol;
    this.apply(this.protocol.close());
    if (notFound) {
      this.notice('error', 'Claude Code was not found on this computer. Install it (https://claude.com/claude-code), sign in once in a terminal, then send your message again.');
    } else if (!stopping && (error || busy) && !this.justFailed()) {
      this.notice('error', `Claude Code ended unexpectedly. ${(error ?? '').slice(0, 400)}`.trim());
    }
  }

  /** Claude Code often reports the reason itself before it ends. */
  private justFailed(): boolean {
    const last = this.items.at(-1);
    return last?.kind === 'notice' && last.level === 'error';
  }

  private endSession(now = false): void {
    this.clearTimers();
    this.asked.clear();
    this.session?.end(now);
    this.session = undefined;
  }

  private idleSoon(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = this.session && setTimeout(() => this.endSession(), IDLE_MS);
  }

  private stop(): void {
    if (!this.protocol.busy || this.protocol.stopping) return;
    this.protocol.stopping = true;
    const unread = this.protocol.unreadMessages();
    for (const [id, text] of unread) this.dropped.set(id, text);
    this.session?.interrupt(unread.map(([id]) => id));
    for (const task_id of this.protocol.runningTasks()) this.ask('stop_task', { task_id }, () => {});
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = setTimeout(() => {
      // Typed after Stop, and lost with the process.
      for (const [id, text] of this.protocol.unreadMessages()) this.dropped.set(id, text);
      this.endSession(true);
      this.apply(this.protocol.close());
      this.stopped();
    }, STOP_MS);
  }

  private stopped(): void {
    const lost = [...this.dropped.values()];
    this.dropped.clear();
    this.notice('info', lost.length ? `Stopped. Claude did not read:\n\n${lost.join('\n\n')}` : 'Stopped.');
  }

  private async resume(id: string): Promise<void> {
    const items = await loadChat(this.home(), id, this.toolEnv(), `c${this.chats + 1}-old-`);
    this.reset();
    this.items = items;
    this.resumeId = id;
    this.flow.agent.ownSession(id);
    this.posted.fire({ type: 'chat', items, status: this.status() });
  }

  /** The folder Claude Code runs in, as it names it itself. */
  private home(): string {
    return realPath(this.flow.agent.folder.uri.fsPath);
  }

  private terminal(): void {
    if (this.protocol.busy) return;
    this.endSession(); // two processes must not write to one conversation
    if (this.resumeId) this.flow.agent.ownSession(this.resumeId, false);
    const terminal = vscode.window.createTerminal({ name: 'Claude Code', cwd: this.flow.agent.folder.uri });
    terminal.show();
    terminal.sendText(`"${findClaude()}"${this.resumeId ? ` --resume ${this.resumeId}` : ''}`);
  }

  private reset(): void {
    this.endSession(true);
    this.apply(this.protocol.close()); // ends the change set and takes the cursor away
    this.chats++;
    this.dropped.clear();
    this.items = [];
    this.resumeId = undefined;
    this.context = undefined;
    this.lastStatus = '';
    this.protocol = this.newProtocol();
    this.posted.fire({ type: 'chat', items: [], status: this.status() });
    this.posted.fire({ type: 'chatAgents', agents: [] });
  }

  private setModel(model: string): void {
    if (model === this.model) return;
    this.model = model;
    void this.state.update(MODEL_KEY, model);
    // The new model may not know the chosen effort.
    const efforts = this.info?.models.find((m) => m.value === model)?.efforts;
    if (this.effort && efforts && !efforts.includes(this.effort)) {
      this.effort = '';
      void this.state.update(EFFORT_KEY, '');
    }
    this.choose(model, 'set_model', { model });
    if (this.mode === 'auto' && this.info?.models.find((m) => m.value === model)?.auto === false) this.setMode('ask');
  }

  private setEffort(effort: string): void {
    if (effort === this.effort) return;
    this.effort = effort;
    void this.state.update(EFFORT_KEY, effort);
    this.choose(effort, 'apply_flag_settings', { settings: { effortLevel: effort } });
  }

  /** Apply a choice to the running process. Back to "my settings" needs a new one, as with the mode. */
  private choose(value: string, subtype: string, fields: object): void {
    if (!value) this.restartWhenIdle = true;
    else this.ask(subtype, fields, () => {});
    this.askApplied();
    this.postStatus();
  }

  private setMode(mode: ChatMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    void this.state.update(MODE_KEY, mode);
    if (this.session) {
      // Back to "my settings": only a new process reads them again. Until then ask, which is the careful choice.
      this.restartWhenIdle ||= mode === 'settings';
      this.modeRequest = this.session.setMode(mode === 'settings' ? 'ask' : mode);
    }
    this.postStatus();
  }

  // --- what Claude Code reports ---

  private apply(events: ProtocolEvent[]): void {
    for (const e of events) this.applyOne(e);
    if (!events.length) return;
    // The turn ended (and maybe the next one began): Stop has done its work.
    if (this.stopTimer && !this.protocol.stopping) {
      clearTimeout(this.stopTimer);
      this.stopTimer = undefined;
      this.stopped();
    }
    clearTimeout(this.wakeTimer);
    this.wakeTimer = this.protocol.awaitsWake ? setTimeout(() => this.apply(this.protocol.noWake()), WAKE_MS) : undefined;
    this.postStatus();
  }

  private applyOne(e: ProtocolEvent): void {
    switch (e.type) {
      case 'item':
        this.putItem(e.item);
        break;
      case 'step':
        this.flushDelayed(); // the text before a step belongs before it
        this.posted.fire({ type: 'agentStep', step: e.step });
        break;
      case 'usage':
        this.setUsage({ ...this.usage, ...e.usage }); // it may name only one of the limits
        break;
      case 'agents':
        this.posted.fire({ type: 'chatAgents', agents: e.agents });
        break;
      case 'reply':
        this.session?.write(e.message);
        break;
      case 'session':
        this.resumeId = e.id;
        this.flow.agent.ownSession(e.id);
        this.confirmedId = true;
        break;
      case 'mode':
        this.cliMode(e.mode);
        break;
      case 'response':
        this.answered(e.id, e.error, e.data);
        if (e.id !== this.modeRequest) break;
        this.modeRequest = undefined;
        if (e.error) {
          this.restartWhenIdle = true;
          this.notice('info', 'Claude Code did not switch the mode right away. It applies from your next message.');
        }
        break;
      case 'turnStart':
        if (e.prompt) this.record({ kind: 'prompt', prompt: e.prompt });
        break;
      case 'turnEnd':
        this.record({ kind: 'stop' });
        this.changes.turnEnd();
        for (const s of this.commands.values()) s.to = Math.min(s.to, Date.now()); // the ones in the background
        this.look(true);
        this.askUsage();
        this.ask('get_context_usage', {}, (data) => {
          this.context = parseContext(data);
          this.postStatus();
        });
        break;
      case 'toolStart':
        this.changes.start(e.id, e.tool, e.abs); // first: Claude Code may write any moment
        if (COMMANDS.test(e.tool)) {
          this.commands.set(e.id, { from: Date.now(), to: Infinity, agent: e.agent, text: JSON.stringify(e.input) });
          this.lookSoon();
        }
        this.record({ kind: 'tool', phase: 'pre', id: e.id, tool: e.tool, path: this.relative(e.abs), added: 0, removed: 0 });
        break;
      case 'toolReady':
        this.changes.ready(e.id);
        // The user may have thought about it for minutes, and edited files meanwhile.
        {
          const waited = this.commands.get(e.id);
          if (waited) waited.from = Date.now();
        }
        break;
      case 'toolEnd': {
        this.changes.end(e);
        if (e.abs && e.ok && e.tool !== 'Read') this.commandSteps.shown(e.abs, readState(e.abs)); // its own step showed it
        const span = this.commands.get(e.id);
        if (span) {
          if (e.input.run_in_background !== true) span.to = Date.now();
          this.lookSoon();
        }
        if (!e.ok) break; // Claude Code calls PostToolUse only for tools that worked
        const tool = { kind: 'tool' as const, id: e.id, tool: e.tool, path: this.relative(e.abs), added: e.added, removed: e.removed };
        this.record({ ...tool, phase: 'pre', existed: e.existed });
        this.record({ ...tool, phase: 'post' });
        break;
      }
    }
  }

  private answered(id: string, error: string | undefined, data: unknown): void {
    const done = this.asked.get(id);
    this.asked.delete(id);
    if (!error) done?.(data);
  }

  /** Claude Code leaves plan mode by itself after a plan was approved, and auto mode where that is not allowed.
      The button must say what is really on. Not saved: the user did not choose it. */
  private cliMode(cli: string): void {
    if ((this.mode !== 'plan' && this.mode !== 'auto') || cli === this.mode || this.modeRequest) return;
    this.mode = CLI_MODES[cli] ?? 'settings';
  }

  /** Cards, trail and replay read the change sets. With hooks installed, those already get everything. */
  private record(event: RecordedEvent): void {
    if (!this.hooked) this.flow.agent.applyEvent({ ...event, ts: Date.now(), session: CHANGE_SET_SESSION });
  }

  private relative(abs: string | undefined): string | undefined {
    return abs && toProjectRelative(abs, this.flow.agent.folder.uri.fsPath, this.flow.roots().map((r) => r.dir));
  }

  // --- to the webview ---

  private status(): ChatStatus {
    return { busy: this.protocol.busy, mode: this.mode, model: this.model, effort: this.effort, ponytail: this.ponytail, applied: this.applied, context: this.context };
  }

  private postStatus(): void {
    const status = this.status();
    const key = JSON.stringify(status);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    this.flushDelayed();
    this.posted.fire({ type: 'chatStatus', status });
  }

  private notice(level: 'info' | 'error', text: string): void {
    this.putItem({ id: `notice-${randomUUID()}`, kind: 'notice', level, text });
  }

  private putItem(item: ChatItem): void {
    // From the end: it is nearly always one of the last.
    let at = this.items.length - 1;
    while (at >= 0 && this.items[at].id !== item.id) at--;
    if (at >= 0) this.items[at] = item;
    else this.items.push(item);
    if (this.items.length > MAX_ITEMS) this.items.splice(0, this.items.length - MAX_ITEMS);

    if (this.delayed && this.delayed.id !== item.id) this.flushDelayed();
    this.delayed = item;
    if (item.kind === 'assistant' && item.streaming) this.streamTimer ??= setTimeout(() => this.flushDelayed(), streamPause(item.text.length));
    else this.flushDelayed();
  }

  private flushDelayed(): void {
    if (this.streamTimer) clearTimeout(this.streamTimer);
    this.streamTimer = undefined;
    const item = this.delayed;
    this.delayed = undefined;
    if (item) this.posted.fire({ type: 'chatItem', item });
  }

  // --- files ---

  private newProtocol(): Protocol {
    return new Protocol(this.toolEnv(), `c${this.chats}-`);
  }

  private toolEnv(): ToolEnv {
    return {
      resolve: (p) => this.local(path.resolve(this.flow.agent.folder.uri.fsPath, p)),
      fileKey: (abs) => {
        const key = this.flow.keyFor(vscode.Uri.file(abs));
        return key && !isExcluded(key.slice(key.indexOf('/') + 1)) ? key : undefined;
      },
      shortPath: (abs) => {
        const key = this.flow.keyFor(vscode.Uri.file(abs));
        if (key) return this.flow.roots().length > 1 ? key : key.slice(key.indexOf('/') + 1);
        return abs.startsWith(homedir() + path.sep) ? `~${abs.slice(homedir().length)}` : abs;
      },
      exists: existsSync,
      read: (abs) => {
        try {
          return statSync(abs).size > READ_MAX ? undefined : readFileSync(abs, 'utf8');
        } catch {
          return undefined;
        }
      },
    };
  }

  /** Claude Code reports real paths; a project opened through a symbolic link has another one here. */
  private local(abs: string): string {
    if (this.realDirs.some((d) => abs.startsWith(d.dir + path.sep))) return abs;
    const d = this.realDirs.find((r) => abs.startsWith(r.real + path.sep));
    return d ? d.dir + abs.slice(d.real.length) : abs;
  }

  private clearTimers(): void {
    for (const t of [this.stopTimer, this.idleTimer, this.wakeTimer]) if (t) clearTimeout(t);
    this.stopTimer = this.idleTimer = undefined;
  }

  dispose(): void {
    this.endSession(true);
    if (this.streamTimer) clearTimeout(this.streamTimer);
    clearTimeout(this.lookTimer);
    this.baseline = undefined;
    this.saving.dispose();
    this.editor.dispose();
    this.posted.dispose();
  }
}

/** Only "it is not there" means missing. A file we may not read exists, and must not be taken for a new one. */
function readState(abs: string): FileState {
  try {
    const info = statSync(abs);
    if (!info.isFile()) return UNREADABLE;
    if (info.size > TEXT_MAX) return TOO_LARGE;
    const state = stateOf(readFileSync(abs));
    return state.kind === 'text' ? { ...state, runs: (info.mode & 0o111) !== 0 } : state;
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'missing' } : UNREADABLE;
  }
}

type RecordedEvent = DistributiveOmit<Parameters<FlowService['agent']['applyEvent']>[0], 'ts' | 'session'>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
