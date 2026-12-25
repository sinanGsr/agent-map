// Runs the user's own Claude Code once, read-only, and returns its answer. The extension itself never
// talks to the network: this uses the program and the account the user already has.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** VS Code started from the Dock does not see the shell's PATH, so look in the usual places too. */
export function findClaude(): string {
  const candidates = [join(homedir(), '.local/bin/claude'), join(homedir(), '.claude/local/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
  return candidates.find((p) => existsSync(p)) ?? 'claude';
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
