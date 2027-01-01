import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { repoDirs, repoFacts } from '../src/sources/git';
import { lanesOf } from '../webview/flow/gitLanes';

describe('the small Git graph, with a real repository', () => {
  let dir = '';
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Ann', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' }).toString().trim();
  const write = (rel: string, text: string) => (mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }), writeFileSync(path.join(dir, rel), text));
  const commit = (rel: string, subject: string) => (write(rel, subject), git('add', '.'), git('commit', '-qm', subject));
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-map-')));
    git('init', '-q', '-b', 'main');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('has nothing to say without a commit', async () => {
    expect(await repoFacts(dir)).toBeUndefined();
  });

  it('reads branch, distance, files and what a merge brought', async () => {
    commit('src/a b é.ts', 'one, "quoted"');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('remote', 'add', 'origin', dir);
    git('branch', '-q', '--set-upstream-to=origin/main');
    git('checkout', '-qb', 'feature');
    commit('src/f.ts', 'feature');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'merge', 'feature');
    write('src/f.ts', 'changed');
    write('new.ts', 'x');
    const facts = (await repoFacts(dir))!;
    expect(facts).toMatchObject({ branch: 'main', ahead: 2, behind: 0 });
    expect(facts.uncommitted.sort()).toEqual(['new.ts', 'src/f.ts']);
    expect(facts.commits.map((c) => [c.subject, c.files, c.parents.length, !!c.head, !!c.unpushed])).toEqual([
      ['merge', ['src/f.ts'], 2, true, true], ['feature', ['src/f.ts'], 1, false, true], ['one, "quoted"', ['src/a b é.ts'], 0, false, false],
    ]);
    expect(facts.commits[1]).toMatchObject({ refs: ['feature'], author: 'Ann' });
    expect(facts.commits[2].refs).toEqual(['origin/main']);
  });

  it('reads the same whatever the user set up, and with a tag named like the branch', async () => {
    const key = path.join(dir, 'key');
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    writeFileSync(path.join(dir, '.gitignore'), 'key*\n');
    for (const [k, v] of Object.entries({ 'gpg.format': 'ssh', 'user.signingkey': `${key}.pub`, 'gpg.ssh.allowedSignersFile': `${key}s`, 'log.showSignature': 'true', 'log.showRoot': 'false' })) git('config', k, v);
    writeFileSync(`${key}s`, `t@t ${readFileSync(`${key}.pub`)}`);
    for (const f of ['a.ts', 'b.ts']) (write(f, f), git('add', f), git('commit', '-qm', f, '-S'));
    git('tag', 'main');
    const facts = (await repoFacts(dir))!;
    expect(facts.branch).toBe('main');
    expect(facts.commits.map((c) => c.files)).toEqual([['b.ts'], ['a.ts']]);
  });

  it('finds the repositories inside of a folder that is none', async () => {
    const outer = dir;
    rmSync(path.join(outer, '.git'), { recursive: true });
    for (const name of ['app', 'api']) {
      dir = path.join(outer, name);
      mkdirSync(dir);
      git('init', '-q');
    }
    dir = outer;
    mkdirSync(path.join(outer, 'docs'));
    expect((await repoDirs([outer])).map((d) => path.basename(d)).sort()).toEqual(['api', 'app']);
  });
});

describe('lanesOf', () => {
  const c = (hash: string, ...parents: string[]) => ({ hash, parents });
  it('keeps one line straight, and opens a column for a branch', () => {
    expect(lanesOf([c('b', 'a'), c('a')])).toEqual([
      { at: 0, lines: [{ from: 0, to: 0, half: 'bottom' }] }, { at: 0, lines: [{ from: 0, to: 0, half: 'top' }] },
    ]);
    const merge = lanesOf([c('m', 'x', 'f'), c('f', 'o'), c('x', 'o'), c('o')]);
    expect(merge.map((l) => l.at)).toEqual([0, 1, 0, 0]);
    expect(merge[0].lines).toEqual([{ from: 0, to: 0, half: 'bottom' }, { from: 0, to: 1, half: 'bottom' }]);
    // Both columns end in the commit they share.
    expect(merge[3].lines.every((l) => l.to === 0 && l.half === 'top')).toBe(true);
  });
  it('joins every line of a row to the next row', () => {
    const lanes = lanesOf([c('1', '4'), c('2', '3'), c('3', '5', '4'), c('4', '5'), c('5', '6'), c('7', '6'), c('6')]);
    const ends = (l: (typeof lanes)[0], half: string, side: 'from' | 'to') => [...new Set(l.lines.filter((x) => x.half === half).map((x) => x[side]))].sort();
    for (let i = 1; i < lanes.length; i++) expect(ends(lanes[i], 'top', 'from')).toEqual(ends(lanes[i - 1], 'bottom', 'to'));
  });
});
