import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  ran: [] as any[][], info: [] as string[], errors: [] as string[], status: [] as any[][], answer: undefined as string | undefined,
  commands: {} as Record<string, any>, provider: undefined as any, closed: undefined as any, editor: undefined as any, broken: false,
}));
vi.mock('vscode', () => {
  const none = { dispose() {} };
  return {
    Disposable: { from: (...all: any[]) => ({ dispose: () => all.forEach((d) => d.dispose()) }) },
    Uri: { from: (u: any) => ({ query: '', ...u, fsPath: u.path }) },
    commands: {
      registerCommand: (id: string, f: any) => ((fake.commands[id] = f), none),
      executeCommand: async (...args: any[]) => {
        if (fake.broken) throw new Error('broken');
        fake.ran.push(args);
      },
    },
    workspace: {
      registerTextDocumentContentProvider: (_: string, p: any) => ((fake.provider = p), none),
      onDidCloseTextDocument: (f: any) => ((fake.closed = f), none),
    },
    window: {
      get activeTextEditor() { return fake.editor; },
      showInformationMessage: async (m: string) => (fake.info.push(m), fake.answer),
      showErrorMessage: async (m: string) => void fake.errors.push(m),
      setStatusBarMessage: (...args: any[]) => (fake.status.push(args), none),
    },
  };
});

import { committedText } from '../src/sources/committed';
import { COMPARE, compareWithLastCommit, registerCompare } from '../src/views/compare';

let dir = '';
const abs = (rel: string) => path.join(dir, rel);
const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Ann', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' }).toString().trim();
const write = (rel: string, text: string | Buffer) => (mkdirSync(path.dirname(abs(rel)), { recursive: true }), writeFileSync(abs(rel), text));
const commit = (files: Record<string, string | Buffer>) => {
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  git('add', '.');
  git('commit', '-qm', 'x');
};
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-map-')));
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('committedText', () => {
  it('gives the text of the last commit, whatever the name', async () => {
    const names = ['src/a b é.ts', `src/it's "x".ts`, '-dash.ts', ':(top)x.ts', 'app/[id]/*.tsx', 'src/日本.ts'];
    commit(Object.fromEntries(names.map((n) => [n, `old ${n}\n`])));
    for (const n of names) {
      expect(await committedText(abs(n)), n).toEqual({ kind: 'same' });
      write(n, 'now\n');
      expect(await committedText(abs(n)), n).toEqual({ kind: 'text', text: `old ${n}\n`, dir: path.dirname(abs(n)), commit: git('rev-parse', 'HEAD') });
    }
  });

  it('knows a deleted file, also when its folder is gone', async () => {
    commit({ 'a/b/c.ts': 'old', 'a/d.ts': 'd', 'top.ts': 't' });
    rmSync(abs('a'), { recursive: true });
    expect(await committedText(abs('a/b/c.ts'))).toMatchObject({ kind: 'text', text: 'old', dir });
    expect(await committedText(abs('a/b/never.ts'))).toEqual({ kind: 'none' });
  });

  it('tells new from ignored', async () => {
    commit({ '.gitignore': '*.log\n' });
    for (const rel of ['new.ts', 'x.log', 'staged.ts']) write(rel, 'x');
    git('add', 'staged.ts');
    expect(await committedText(abs('new.ts'))).toEqual({ kind: 'new' });
    expect(await committedText(abs('staged.ts'))).toEqual({ kind: 'new' });
    expect(await committedText(abs('x.log'))).toEqual({ kind: 'none' });
    expect(await committedText(abs('.git/config'))).toEqual({ kind: 'none' });
    expect(await committedText(dir)).toEqual({ kind: 'none' });
  });

  it('has nothing without a commit, or without Git', async () => {
    write('a.ts', 'x');
    expect(await committedText(abs('a.ts'))).toEqual({ kind: 'none' });
    rmSync(abs('.git'), { recursive: true });
    expect(await committedText(abs('a.ts'))).toEqual({ kind: 'none' });
  });

  it('leaves binary and very large files alone', async () => {
    const large = 'x'.repeat(2 * 1024 * 1024 + 1);
    commit({ 'a.png': Buffer.from([1, 0, 2]), 'large.txt': large, 'grown.txt': 'x' });
    write('a.png', 'text now');
    write('large.txt', 'small now');
    write('grown.txt', large);
    write('new.png', Buffer.from([0]));
    for (const rel of ['a.png', 'large.txt', 'grown.txt', 'new.png']) expect(await committedText(abs(rel)), rel).toEqual({ kind: 'binary' });
  });

  it('gives the line ends of the disk, and does not call them a difference', async () => {
    commit({ '.gitattributes': '*.txt text eol=crlf\n', 'sub/a.txt': 'one\r\ntwo\r\n' });
    write('sub/a.txt', 'one\ntwo\n'); // as a script would write it
    expect(await committedText(abs('sub/a.txt'))).toEqual({ kind: 'same' });
    write('sub/a.txt', 'one\r\n2\r\n');
    expect(await committedText(abs('sub/a.txt'))).toMatchObject({ kind: 'text', text: 'one\r\ntwo\r\n' });
  });

  it('follows a link', async () => {
    commit({ 'real.ts': 'old' });
    symlinkSync('real.ts', abs('link.ts'));
    write('real.ts', 'now');
    expect(await committedText(abs('link.ts'))).toMatchObject({ kind: 'text', text: 'old' });
  });
});

describe('the command', () => {
  let registered: { dispose(): void };
  const uri = (rel: string): any => ({ scheme: 'file', fsPath: abs(rel) });
  const run = (rel?: string) => fake.commands[COMPARE](rel && uri(rel));
  const text = (u: any) => fake.provider.provideTextDocumentContent(u);
  beforeEach(() => {
    Object.assign(fake, { ran: [], info: [], errors: [], status: [], answer: undefined, editor: undefined, broken: false });
    registered = registerCompare();
  });
  afterEach(() => registered.dispose());

  it('opens the diff, and frees the text when the document closes', async () => {
    commit({ 'src/a.ts': 'old' });
    write('src/a.ts', 'now');
    await run('src/a.ts');
    const [id, left, right, title, options] = fake.ran[0];
    expect([id, right, title, options]).toEqual(['vscode.diff', uri('src/a.ts'), 'a.ts (last commit ↔ now)', { preview: true }]);
    expect(left).toMatchObject({ scheme: 'agent-map-commit', path: expect.stringMatching(/\/a\.ts$/) });
    expect(text(left)).toBe('old');
    fake.closed({ uri: left });
    expect(text(left)).toMatch(/no longer kept/);
  });

  it('takes the file of the active editor when it has no argument', async () => {
    await run();
    expect(fake.info[0]).toMatch(/open a file first/);
    write('a.ts', 'x');
    commit({ 'b.ts': 'b' });
    write('a.ts', 'y');
    fake.editor = { document: { uri: uri('a.ts') } };
    await run();
    expect(fake.ran[0][0]).toBe('vscode.diff');
  });

  it('shows an empty side for a new and for a deleted file', async () => {
    commit({ 'gone.ts': 'old' });
    rmSync(abs('gone.ts'));
    write('new.ts', 'x');
    await run('gone.ts');
    await run('new.ts');
    const [gone, fresh] = fake.ran;
    expect([text(gone[1]), text(gone[2]), gone[3]]).toEqual(['old', '', 'gone.ts (last commit ↔ now)']);
    expect([text(fresh[1]), fresh[2], fresh[3]]).toEqual(['', uri('new.ts'), 'new.ts (not in the last commit ↔ now)']);
  });

  it('remembers 20 texts', async () => {
    commit({ 'a.ts': 'old' });
    write('a.ts', 'now');
    for (let i = 0; i < 21; i++) await run('a.ts');
    expect(fake.ran.map((r) => text(r[1]) === 'old')).toEqual([false, ...Array(20).fill(true)]);
  });

  it('asks before it opens a file without a difference', async () => {
    commit({ 'a.ts': 'old' });
    await run('a.ts');
    expect(fake.info).toEqual(['Nothing differs from the last commit in a.ts. Open the file?']);
    expect(fake.ran).toEqual([]);
    fake.answer = 'Open File';
    await run('a.ts');
    expect(fake.ran).toEqual([['vscode.open', uri('a.ts'), { preview: true }]]);
  });

  it('opens what it cannot compare, and says why', async () => {
    write('a.ts', 'x');
    await run('a.ts');
    commit({ 'a.png': Buffer.from([0]) });
    await run('a.png');
    expect(fake.ran.map((r) => r[0])).toEqual(['vscode.open', 'vscode.open']);
    expect(fake.status).toEqual([[expect.stringMatching(/no commit/), 4000], [expect.stringMatching(/binary/), 4000]]);
  });

  it('never throws', async () => {
    commit({ 'a.ts': 'old' });
    write('a.ts', 'now');
    await run('nowhere.ts');
    await compareWithLastCommit({ scheme: 'untitled', fsPath: 'Untitled-1' } as any);
    expect(fake.info).toEqual([expect.stringMatching(/not on the disk/), expect.stringMatching(/not a file/)]);
    fake.broken = true;
    await run('a.ts');
    expect(fake.errors).toEqual([expect.stringMatching(/could not compare a\.ts\. broken/)]);
  });
});
