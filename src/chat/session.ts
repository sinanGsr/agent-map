// One running Claude Code process that takes messages on stdin and reports on stdout, line by line.
// No `vscode` import: it can be run from a plain Node script.
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { splitLines } from '../model/events';
import type { ChatImage, ChatMode } from '../shared/chat';
import { findClaude } from '../sources/claudeCli';

/** After closing stdin the process should end by itself. */
const END_GRACE_MS = 3000;
const STDERR_KEEP = 2000;
/** The last output arrives right after the process has ended. */
const LAST_OUTPUT_MS = 1000;

export interface SessionOptions {
  /** The first is the working directory, the others are added. */
  dirs: string[];
  mode: ChatMode;
  /** '' = not passed, the user's settings decide. */
  model?: string;
  effort?: string;
  /** More instructions for Claude, after its own. Only what the user has switched on. */
  rules?: string;
  /** This Claude Code keeps the instructions of a conversation as they were at its start, unless told otherwise. */
  keepsRules?: boolean;
  /** Session id of the conversation to continue. */
  resume?: string;
  onLine(line: string): void;
  /** Once, unless we ended the session ourselves with `end`. `error`: readable reason, when there is one. */
  onExit(error: string | undefined, notFound: boolean): void;
  /** Only for tests, e.g. a cheap model. The product adds nothing to what the user has set up. */
  extraArgs?: string[];
}

/** Our mode names -> Claude Code's. 'settings' is missing on purpose: no flag, the user's settings decide. */
const CLI_MODE: Record<Exclude<ChatMode, 'settings'>, string> = { ask: 'default', acceptEdits: 'acceptEdits', plan: 'plan', auto: 'auto' };

export function chatArgs(o: Pick<SessionOptions, 'dirs' | 'mode' | 'model' | 'effort' | 'rules' | 'keepsRules' | 'resume' | 'extraArgs'>): string[] {
  const mode = o.mode === 'settings' ? undefined : CLI_MODE[o.mode];
  return [
    '--print',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose', // required by stream-json
    '--include-partial-messages',
    '--permission-prompt-tool', 'stdio', // permission questions come to us instead of being refused
    ...(mode ? ['--permission-mode', mode] : []),
    ...(o.model ? ['--model', o.model] : []),
    ...(o.effort ? ['--effort', o.effort] : []),
    ...(o.rules ? ['--append-system-prompt', o.rules, ...(o.keepsRules ? ['--system-prompt-snapshot', 'off'] : [])] : []),
    ...(o.resume ? ['--resume', o.resume] : []),
    ...o.dirs.slice(1).flatMap((d) => ['--add-dir', d]),
    ...(o.extraArgs ?? []),
  ];
}

export class ChatSession {
  private readonly child: ChildProcess;
  private rest = '';
  private stderr = '';
  private over = false;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly o: SessionOptions) {
    const env = { ...process.env };
    // Set when the editor was started from a Claude Code terminal; the child would think it runs inside that one.
    delete env.CLAUDECODE;
    this.child = spawn(findClaude(), chatArgs(o), { cwd: o.dirs[0], env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdout!.setEncoding('utf8').on('data', (d: string) => this.onData(d));
    this.child.stderr!.setEncoding('utf8').on('data', (d: string) => (this.stderr = (this.stderr + d).slice(-STDERR_KEEP)));
    this.child.stdin!.on('error', () => {}); // the process may already be gone; 'close' reports it
    this.child.on('error', (e: NodeJS.ErrnoException) => this.finish(e.message, e.code === 'ENOENT'));
    // 'close' waits for the output to close, and a program Claude Code has started may hold that open for hours.
    this.child.on('exit', () => {
      this.timers.add(setTimeout(() => {
        this.child.stdout!.destroy();
        this.child.stderr!.destroy();
      }, LAST_OUTPUT_MS));
    });
    this.child.on('close', (code) => {
      this.timers.forEach(clearTimeout);
      this.timers.clear();
      this.finish(code ? this.stderr.trim() || `Claude Code ended with exit code ${code}.` : undefined, false);
    });
  }

  private onData(chunk: string): void {
    const { lines, rest } = splitLines(this.rest, chunk);
    this.rest = rest;
    for (const line of lines) {
      if (this.over) return; // ended by the handler of an earlier line
      this.o.onLine(line);
    }
  }

  private finish(error: string | undefined, notFound: boolean): void {
    if (this.over) return;
    this.over = true;
    this.o.onExit(error, notFound);
  }

  write(message: object): void {
    if (this.child.stdin!.writable) this.child.stdin!.write(JSON.stringify(message) + '\n');
  }

  /** `id` must be a UUID: Claude Code reports with it when it reads the message. */
  say(id: string, text: string, images: ChatImage[] = []): void {
    const pictures = images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.type, data: i.data } }));
    const content = pictures.length ? [...pictures, ...(text ? [{ type: 'text', text }] : [])] : text;
    this.write({ type: 'user', uuid: id, message: { role: 'user', content } });
  }

  /** Returns the id that the matching control_response carries. */
  control(subtype: string, fields: object = {}): string {
    const id = randomUUID();
    this.write({ type: 'control_request', request_id: id, request: { subtype, ...fields } });
    return id;
  }

  /** Take back messages that were not read yet, then stop the running turn. */
  interrupt(unread: string[]): void {
    for (const message_uuid of unread) this.control('cancel_async_message', { message_uuid });
    this.control('interrupt');
  }

  setMode(mode: Exclude<ChatMode, 'settings'>): string {
    return this.control('set_permission_mode', { mode: CLI_MODE[mode] });
  }

  /** End the process without further callbacks. Idle: let it finish by itself. `now`: stop it. */
  end(now = false): void {
    this.over = true;
    this.child.stdin!.end();
    if (now) this.child.kill();
    else this.later(END_GRACE_MS, () => this.child.kill());
    this.later(2 * END_GRACE_MS, () => this.child.kill('SIGKILL'));
  }

  private later(ms: number, run: () => void): void {
    if (this.child.exitCode !== null || this.child.signalCode !== null || this.child.pid === undefined) return;
    this.timers.add(setTimeout(run, ms));
  }
}
