import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChangeLog, Pace } from '../src/flow/changes';
import { StringPool } from '../src/flow/compact';
import { Disk } from '../src/flow/disk';
import { ScanJobs } from '../src/flow/jobs';
import { keyOfPath, rootsOf } from '../src/flow/roots';
import { FlowScanner } from '../src/flow/scan';
import { mayMatter } from '../src/flow/walk';

const route = (p: string) => `const app = require('express')();\napp.get('${p}', (req, res) => res.send(1));\n`;

let dir: string;
const put = async (rel: string, text: string) => {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
};
beforeEach(async () => void (dir = await mkdtemp(path.join(tmpdir(), 'agent-map-'))));
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('scan of what the watcher saw', () => {
  const roots = () => [{ key: 'app', dir }];
  const labels = (g: { nodes: { label: string }[] }) => g.nodes.map((n) => n.label);

  /** The same as a scanner that never saw the project before. */
  const check = async (scan: FlowScanner, changes: { edited?: string[]; moved?: string[] }, hidden: string[] = []) => {
    const g = await scan.scan(roots(), hidden, { edited: [], moved: [], ...changes });
    expect(g).toEqual(await new FlowScanner().scan(roots(), hidden));
    return g;
  };

  it('gives what a full scan gives, after every kind of change', async () => {
    await put('package.json', '{"dependencies":{"express":"4"}}');
    await put('a/one.js', route('/one'));
    await put('b/two.js', route('/two'));
    const scan = new FlowScanner();
    await scan.scan(roots(), []);

    await put('a/one.js', route('/uno'));
    expect(labels(await check(scan, { edited: ['app/a/one.js'] }))).toEqual(['/uno', '/two']);
    // The watcher may name only the outermost of several new folders, or only the file in them.
    await put('c/d/three.js', route('/three'));
    await check(scan, { moved: ['app/c'] });
    await put('e/f/g/four.js', route('/four'));
    expect(labels(await check(scan, { moved: ['app/e/f/g/four.js'] }))).toContain('/four');
    await rename(path.join(dir, 'c'), path.join(dir, 'aa'));
    await check(scan, { moved: ['app/c', 'app/aa'] });
    await rm(path.join(dir, 'e'), { recursive: true });
    expect(labels(await check(scan, { moved: ['app/e'] }))).toEqual(['/uno', '/two', '/three']);
    // A manifest changes what is entered next to it.
    await put('aa/ios/x.js', route('/native'));
    expect(labels(await check(scan, { moved: ['app/aa/ios'] }))).toContain('/native');
    await put('aa/pubspec.yaml', 'name: x');
    expect(labels(await check(scan, { moved: ['app/aa/pubspec.yaml'] }))).not.toContain('/native');
    await put('package.json', '{"dependencies":{"fastify":"4"}}');
    expect((await check(scan, { edited: ['app/package.json'] })).roots[0].stack).toBe('Fastify');
    await put('x.rb', '');
    expect((await check(scan, { moved: ['app/x.rb'] })).unread).toEqual({ language: 'Ruby', files: 1 });
    expect(labels(await check(scan, {}, ['app/b']))).not.toContain('/two');
    expect(labels(await check(scan, {}))).toContain('/two');
  });

  it('reads a folder again that was replaced by another one', async () => {
    await put('a/b/one.js', route('/one'));
    const scan = new FlowScanner();
    await scan.scan(roots(), []);
    await rm(path.join(dir, 'a'), { recursive: true });
    await put('a/b/one.js', route('/other'));
    expect(labels(await check(scan, { moved: ['app/a'] }))).toEqual(['/other']);
  });

  it('reads a reported file even if date and size are the same', async () => {
    await put('one.js', route('/one'));
    const scan = new FlowScanner();
    await scan.scan(roots(), []);
    const { atime, mtime } = await stat(path.join(dir, 'one.js'));
    await put('one.js', route('/two'));
    await utimes(path.join(dir, 'one.js'), atime, mtime);
    expect(labels(await scan.scan(roots(), [], { edited: ['app/one.js'], moved: [] }))).toEqual(['/two']);
  });

  it('finds a file whose creation was missed', async () => {
    await put('one.js', route('/one'));
    const scan = new FlowScanner();
    await scan.scan(roots(), []);
    await put('two.js', route('/two'));
    expect(labels(await scan.scan(roots(), [], { edited: ['app/two.js'], moved: [] }))).toEqual(['/one', '/two']);
  });

  it('looks only at the reported files, and gives the same object when no fact changed', async () => {
    for (let i = 0; i < 50; i++) await put(`s/f${i}.js`, route(`/r${i}`));
    let asked = 0;
    class Counting extends Disk {
      override stat(f: string) { asked++; return super.stat(f); }
      override list(d: string) { asked++; return super.list(d); }
    }
    const scan = new FlowScanner(new Counting());
    const first = await scan.scan(roots(), []);
    asked = 0;
    await put('s/f3.js', route('/r3') + '// a note\n');
    expect(await scan.scan(roots(), [], { edited: ['app/s/f3.js'], moved: [] })).toBe(first);
    expect(asked).toBe(1);
    expect(await scan.scan(roots(), [])).toBe(first);
    await put('s/f3.js', '\n' + route('/r3')); // one line down: the map opens files at a line
    expect(await scan.scan(roots(), [], { edited: ['app/s/f3.js'], moved: [] })).not.toBe(first);
  });
});

describe('jobs', () => {
  it('sends a graph only to who does not have it', async () => {
    await put('p/one.js', route('/one'));
    const jobs = new ScanJobs();
    const saveTo = path.join(dir, 'g.json');
    const ask = { roots: [{ key: 'app', dir: path.join(dir, 'p') }], hidden: [], saveTo };
    const first = await jobs.run({ id: 1, ...ask });
    if ('error' in first) throw new Error(first.error);
    expect(JSON.parse(first.json!).nodes).toHaveLength(1);
    expect(await jobs.run({ id: 2, ...ask, have: first.hash })).toEqual({ id: 2, hash: first.hash });
    expect(await jobs.run({ id: 3, ...ask })).toEqual({ ...first, id: 3 });
    // Another worker finds the same graph for the same code.
    expect(await new ScanJobs().run({ id: 4, ...ask, have: first.hash })).toEqual({ id: 4, hash: first.hash });
    await jobs.flush();
    expect(JSON.parse(await readFile(saveTo, 'utf8')).hash).toBe(first.hash);
  });
});

describe('change log', () => {
  it('asks for everything first, after a loss, for a flood, and now and then', () => {
    let now = 0;
    const log = new ChangeLog(() => now);
    log.edit('app/a.ts');
    expect(log.take()).toBeUndefined();
    log.edit('app/a.ts');
    log.edit('app/a.ts');
    log.move('app/b');
    expect(log.take()).toEqual({ edited: ['app/a.ts'], moved: ['app/b'] });
    expect(log.take()).toEqual({ edited: [], moved: [] });
    log.lose();
    expect(log.take()).toBeUndefined();
    for (let i = 0; i < 501; i++) log.edit(`app/${i}.ts`);
    expect(log.take()).toBeUndefined();
    now += 9 * 60_000;
    expect(log.take()).toBeDefined();
    now += 2 * 60_000;
    expect(log.take()).toBeUndefined();
  });

  it('waits longer while the agent keeps editing, and on a slow machine', () => {
    let now = 0;
    const pace = new Pace(() => now);
    expect(pace.wait()).toBe(800);
    const waits = [1, 2, 3, 4].map(() => (pace.scanned(20), (now += 1000), pace.wait()));
    expect(waits).toEqual([800, 1600, 3200, 3200]);
    now += 60_000;
    expect(pace.wait()).toBe(800);
    pace.scanned(1000);
    expect(pace.wait()).toBe(5000);
    pace.scanned(9000);
    expect(pace.wait()).toBe(10_000);
  });

  it('knows which edits can change the map', () => {
    expect(['src/a.ts', 'src/newfolder', 'pubspec.yaml', 'requirements.txt'].filter(mayMatter)).toHaveLength(4);
    expect(['a.png', 'node_modules/x/a.ts', 'src/a.test.ts', 'tests/a.ts', '.claude/x.js', 'a.ts.tmp.12.ab'].filter(mayMatter)).toEqual([]);
  });
});

describe('file keys', () => {
  it('names each folder once and finds the folder of a path', () => {
    const roots = rootsOf(['/x/app', '/y/app', '/x/app/sub', '/x/app', '/x/api']);
    expect(roots).toEqual([{ key: 'app', dir: '/x/app' }, { key: 'app-2', dir: '/y/app' }, { key: 'api', dir: '/x/api' }]);
    expect(['/y/app/a/b.ts', '/x/app/sub/c.ts', '/x/apple/a.ts', '/x/app'].map((p) => keyOfPath(roots, p))).toEqual(['app-2/a/b.ts', 'app/sub/c.ts', undefined, undefined]);
  });
});

describe('strings', () => {
  it('shares equal strings and changes nothing else', () => {
    const value = { a: ['a long identifier', 'x', { n: 1, u: undefined, z: null, b: true }], b: 'a long identifier' };
    const copy = structuredClone(value);
    expect(new StringPool().compact(value)).toEqual(copy);
  });
});

describe('disk', () => {
  it('asks for several files at once only when every answer takes long', async () => {
    await put('a.js', 'x');
    const file = path.join(dir, 'a.js');
    let now = 0;
    const slow = new Disk(() => (now += 5));
    for (let i = 0; i < 100; i++) expect(slow.read(file)).toBe('x');
    expect(await slow.read(file)).toBe('x');
    expect(slow.read(file)).toBeInstanceOf(Promise);
    expect(await new FlowScanner(slow).scan([{ key: 'app', dir }], [])).toEqual(await new FlowScanner().scan([{ key: 'app', dir }], []));
    await expect(slow.stat(path.join(dir, 'none'))).rejects.toThrow();
  });
});

describe('a project where every file sees every other one', () => {
  it('is linked in reasonable time', async () => {
    const n = 150;
    await put('pubspec.yaml', 'name: shop\nflutter:\n');
    await put('lib/all.dart', Array.from({ length: n }, (_, i) => `export 'package:shop/s${i}_screen.dart';\nexport 'package:shop/a${i}.dart';\n`).join(''));
    for (let i = 0; i < n; i++) {
      await put(`lib/s${i}_screen.dart`, `import 'package:shop/all.dart';\nclass S${i}Screen extends StatelessWidget {\n  Widget build(BuildContext context) {\n    return Card${i}();\n  }\n}\n`);
      await put(`lib/a${i}.dart`, `import 'package:shop/all.dart';\nclass Card${i} extends StatelessWidget {\n  Widget build(BuildContext context) {\n    return Text('${i}', onTap: () => dio.get('/api/r${i}'));\n  }\n}\n`);
    }
    const start = performance.now();
    const g = await new FlowScanner().scan([{ key: 'app', dir }], []);
    expect(g.nodes.filter((x) => x.kind === 'screen')).toHaveLength(n);
    expect(performance.now() - start).toBeLessThan(4000); // was "screens x functions x files"
  }, 20_000);
});
