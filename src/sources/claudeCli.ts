// Runs the user's own Claude Code once, read-only, and returns its answer. The extension itself never
// talks to the network: this uses the program and the account the user already has.
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Where Claude's own editor extension is installed. It brings its own Claude Code. Set in extension.ts,
    because this file does not know `vscode`. */
let editorExtension: () => string | undefined = () => undefined;
export function lookInEditorExtension(dir: () => string | undefined): void {
  editorExtension = dir;
}

/** The newest Claude Code on this computer. There are often two, updated separately: one for the terminal,
    one inside Claude's editor extension. An old one does not know the newest models. */
export function findClaude(): string {
  // VS Code started from the Dock does not see the shell's PATH, so look in the usual places.
  const found = [join(homedir(), '.local/bin/claude'), join(homedir(), '.claude/local/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
  const dir = editorExtension();
  if (dir) found.push(join(dir, 'resources/native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude'));
  return newest(found.filter((p) => existsSync(p)).map((path) => ({ path, version: versionOf(path) }))) ?? 'claude';
}

/** Changes when another Claude Code is used, also when the same one was updated in place. */
export function claudeIdentity(): string {
  const path = findClaude();
  return `${path} ${versionOf(path)}`;
}

const helps = new Map<string, Promise<string>>();
/** Whether the user's Claude Code has this option: an older one would not start with an option it does not know. */
export async function knowsOption(option: string): Promise<boolean> {
  const id = claudeIdentity();
  let help = helps.get(id);
  if (!help) {
    help = new Promise((done) => execFile(findClaude(), ['--help'], { timeout: 5000 }, (err, out) => done(err ? '' : out)));
    helps.set(id, help);
  }
  const text = await help;
  if (!text) helps.delete(id); // too slow this time: ask again the next time
  return text.includes(option);
}

/** On a tie, or when no version is known, the first one. */
export function newest(found: { path: string; version: string }[]): string | undefined {
  const parts = (v: string) => (v || '0').split('.').map(Number);
  const compare = (a: string, b: string) => {
    const [x, y] = [parts(a), parts(b)];
    return x[0] - y[0] || (x[1] ?? 0) - (y[1] ?? 0) || (x[2] ?? 0) - (y[2] ?? 0);
  };
  return found.reduce<{ path: string; version: string } | undefined>((best, f) => (best && compare(f.version, best.version) <= 0 ? best : f), undefined)?.path;
}

/** Read from the files, because asking the program itself takes a moment. '' = unknown. */
export function versionOf(path: string): string {
  try {
    const real = realpathSync(path);
    // The installer links to .../versions/2.1.322, Homebrew to .../claude-code/2.1.322/claude.
    const inPath = /[\\/](\d+\.\d+\.\d+)(?=[\\/]|$)/.exec(real);
    if (inPath) return inPath[1];
    // npm and the editor extension: a package.json one to three folders up.
    for (let dir = dirname(real), i = 0; i < 4; i++, dir = dirname(dir)) {
      const file = join(dir, 'package.json');
      if (!existsSync(file)) continue;
      const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name?: string; version?: string };
      if (pkg.name?.includes('claude-code')) return /^\d+\.\d+\.\d+/.exec(pkg.version ?? '')?.[0] ?? '';
    }
  } catch {
    // Not readable: then it only counts when there is no other.
  }
  return '';
}

export const CLAUDE_ARGS = [
  '--print',
  '--output-format', 'json',
  '--tools', 'Read,Grep,Glob', // it can look at the code, but not change it or run anything
  '--restricted', // file tools stay inside the given folders; the project's hooks do not run (or this would show up on the map)
  '--strict-mcp-config', // no MCP servers
  '--no-session-persistence',
];

export function askClaude(prompt: string, dirs: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = [...CLAUDE_ARGS, ...dirs.slice(1).flatMap((d) => ['--add-dir', d])];
    const child = spawn(findClaude(), args, { cwd: dirs[0], signal, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(e.code === 'ENOENT' ? new Error('Claude Code was not found on this computer.') : e),
    );
    child.on('close', (code) => {
      try {
        const reply = JSON.parse(out) as { result?: string; is_error?: boolean };
        if (reply.is_error || typeof reply.result !== 'string') throw new Error(reply.result ?? 'no result');
        resolve(reply.result);
      } catch (e) {
        reject(new Error((err.trim() || (e as Error).message || `exit code ${code}`).slice(0, 400)));
      }
    });
    child.stdin.on('error', () => {}); // the process may be gone before the prompt is written; 'close' reports it
    child.stdin.end(prompt);
  });
}
