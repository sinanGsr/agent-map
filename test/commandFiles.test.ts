import { execFileSync, execSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stateOf, type FileState } from '../src/chat/changes';
import { Baseline, LIST_MAX, type Touched } from '../src/chat/commandFiles';

let dir = '';
const at = (rel: string) => path.join(dir, rel);
const write = (rel: string, text: string | Uint8Array) => (mkdirSync(path.dirname(at(rel)), { recursive: true }), writeFileSync(at(rel), text));
const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
const read = (abs: string): FileState => (existsSync(abs) ? stateOf(readFileSync(abs)) : { kind: 'missing' });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Runs a real command and says what it changed: path -> text before. */
async function changedBy(command: string, base: Baseline): Promise<Record<string, string | undefined>> {
  await sleep(60); // so that what the test wrote before is outside of the span
  const from = Date.now();
  execSync(command, { cwd: dir, stdio: 'pipe' });
  const found = (await base.touched([{ from, to: Date.now() }])) as Touched[];
  return Object.fromEntries(found.map((f) => [path.relative(dir, f.abs), f.before?.kind === 'text' ? f.before.text : f.before?.kind]));
}
const take = (dirs = [dir]) => Baseline.take(dirs, read);

describe('files changed by commands', () => {
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-map-')));
    git('init', '-q');
    write('.gitignore', 'ignored/\n');
    write('src/a.ts', 'one\n');
    write('src/b b é.ts', 'two\n');
    git('add', '.');
    git('commit', '-qm', 'x');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('finds edited, new, moved and deleted files, with the text before', async () => {
    write('src/old.ts', 'old\n');
    git('add', '.');
    git('commit', '-qm', 'y');
    const base = await take();
    expect(await changedBy(`printf 'ONE\\n' > src/a.ts; echo n > src/new.ts; rm 'src/b b é.ts'; mv src/old.ts src/moved.ts; mkdir ignored; echo x > ignored/x.ts`, base))
      .toEqual({ 'src/a.ts': 'one\n', 'src/new.ts': 'missing', 'src/b b é.ts': 'two\n', 'src/old.ts': 'old\n', 'src/moved.ts': 'missing' });
  });

  it('finds a repository inside of a folder that is none itself', async () => {
    const outer = dir;
    dir = path.join(outer, 'shop'); // not in Git's eyes: the repository of the test is removed first
    rmSync(path.join(outer, '.git'), { recursive: true });
    mkdirSync(dir);
    git('init', '-q');
    write('a.ts', 'one\n');
    git('add', '.');
    git('commit', '-qm', 'x');
    dir = outer;
    expect(await changedBy('echo 2 > shop/a.ts', await take())).toEqual({ 'shop/a.ts': 'one\n' });
  });

  it('goes back to what was not committed, not to the commit', async () => {
    write('src/a.ts', 'mine\n');
    write('draft.ts', 'draft\n');
    const base = await take();
    expect(await changedBy('echo more >> src/a.ts; echo more >> draft.ts', base)).toEqual({ 'src/a.ts': 'mine\n', 'draft.ts': 'draft\n' });
  });

  it('still knows the text when Claude commits, or throws the uncommitted work away', async () => {
    write('src/a.ts', 'mine\n');
    const base = await take();
    expect(await changedBy('git checkout -q -- src/a.ts', base)).toEqual({ 'src/a.ts': 'mine\n' });
    expect(await changedBy(`echo 3 > 'src/b b é.ts'; git add .; git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qm z`, base)).toEqual({ 'src/b b é.ts': 'two\n' });
  });

  it('leaves out what changed while no command ran', async () => {
    rmSync(at('src/b b é.ts')); // deleted long ago, never committed
    const base = await take();
    write('src/a.ts', 'by the user\n');
    expect(await changedBy('echo 3 > c.ts', base)).toEqual({ 'c.ts': 'missing' });
  });

  it('does not take a file for new that was only ignored before', async () => {
    write('ignored/secret.ts', 'secret\n');
    await sleep(20);
    const base = await take();
    expect((await changedBy('echo > .gitignore; echo more >> ignored/secret.ts', base))['ignored/secret.ts']).toBeUndefined();
  });

  it('works in a part of a repository, one without a commit, and skips folders without Git', async () => {
    const part = await take([at('src')]);
    expect(await changedBy('echo 1 > src/a.ts; echo 1 > outside.ts', part)).toEqual({ 'src/a.ts': 'one\n' });
    rmSync(at('.git'), { recursive: true });
    expect(await changedBy('echo 2 > src/a.ts', await take())).toEqual({});
    git('init', '-q');
    expect(await changedBy('echo 3 > src/a.ts; echo 1 > n.ts', await take())).toEqual({ 'src/a.ts': '2\n', 'n.ts': 'missing' });
  });

  it('keeps the line ends of the disk', async () => {
    git('config', 'core.autocrlf', 'true');
    rmSync(at('src/a.ts'));
    git('checkout', '-q', '--', 'src/a.ts');
    expect(readFileSync(at('src/a.ts'), 'utf8')).toBe('one\r\n');
    expect(await changedBy('echo 1 > src/a.ts', await take())).toEqual({ 'src/a.ts': 'one\r\n' });
  });

  it('does not take the target of a symbolic link for the text of a file', async () => {
    symlinkSync('a.ts', at('src/link.ts'));
    git('add', '.');
    git('commit', '-qm', 'link');
    symlinkSync('a.ts', at('src/mine.ts')); // not in the commit
    const base = await take();
    // What `sed -i` does to a link: a file takes its place.
    const found = await changedBy('for f in link mine; do cat src/a.ts > t; echo more >> t; mv -f t src/$f.ts; done', base);
    expect(found).toEqual({ 'src/link.ts': 'opaque', 'src/mine.ts': 'opaque' });
    rmSync(at('src/link.ts'));
    expect(await changedBy('true', base)).toMatchObject({ 'src/link.ts': 'opaque' });
  });

  it('does not take a file for new when only the case of its name changed', async () => {
    write('Draft.ts', 'draft\n');
    const base = await take();
    const found = await changedBy('git mv src/a.ts src/A.ts; echo more >> src/A.ts; mv Draft.ts draft.ts', base);
    const ignoresCase = existsSync(at('src/a.ts')); // as macOS and Windows do
    expect(found['src/A.ts']).toBe(ignoresCase ? 'one\n' : 'missing');
    expect(found['draft.ts']).toBe(ignoresCase ? 'draft\n' : 'missing');
  });

  it('does not take a file for new that came out of an ignored folder', async () => {
    write('ignored/notes.ts', 'only copy\n');
    await sleep(20);
    const base = await take();
    const found = await changedBy('mv ignored/notes.ts src/notes.ts', base);
    expect(Object.keys(found)).toEqual(['src/notes.ts']);
    expect(found['src/notes.ts']).toBeUndefined();
  });

  it('knows which committed files can be run, also with brackets in the name', async () => {
    write('src/[id].sh', 'echo\n');
    chmodSync(at('src/[id].sh'), 0o755);
    git('add', '.');
    git('commit', '-qm', 'run');
    const base = await take();
    const from = Date.now();
    rmSync(at('src/[id].sh'));
    rmSync(at('src/a.ts'));
    const found = (await base.touched([{ from, to: Infinity }])) as Touched[];
    expect(Object.fromEntries(found.map((f) => [path.basename(f.abs), f.before]))).toMatchObject({ '[id].sh': { text: 'echo\n', runs: true }, 'a.ts': { text: 'one\n', runs: false } });
  });

  it('only counts when there are too many', async () => {
    const base = await take();
    const from = Date.now();
    for (let i = 0; i <= LIST_MAX; i++) write(`gen/${i}.ts`, 'x');
    expect(await base.touched([{ from, to: Infinity }])).toBe(LIST_MAX + 1);
  });
});
