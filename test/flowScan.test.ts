import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { graphKey, GraphSaver, loadGraph } from '../src/flow/graphCache';
import { FlowScanner, mapLimit } from '../src/flow/scan';
import { anchored, clean, receiverStart, wordStart } from '../src/flow/text';
import type { FlowGraph } from '../src/shared/flow';

let dir: string;
beforeEach(async () => void (dir = await mkdtemp(path.join(tmpdir(), 'agent-map-'))));
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('clean', () => {
  it('blanks comments and strings, and keeps every position', () => {
    const src = 'a("x\\"y"); // no\n/* b\n c */ `t${f(`u`)}`; https://z; don\'t';
    const c = clean(src, 'js');
    expect(c.code).toBe('a("x\\"y");      \n    \n      `t${f(`u`)}`; https://z; don\'t');
    expect(c.mask).toBe('a("    ");      \n    \n      `          `; https://z; don\'t');
    expect(c.strings.map((s) => s.text)).toEqual(['x\\"y', 't${f(`u`)}']);
  });

  it('survives text that is cut off', () => {
    for (const src of ['"abc', '"abc\\', '`a${b', '/* x', '// x', "'''a"]) for (const lang of ['js', 'py', 'go'] as const) {
      const c = clean(src, lang);
      expect([c.code.length, c.mask.length]).toEqual([src.length, src.length]);
    }
  });
});

describe('anchored', () => {
  it('finds what a global search finds', () => {
    const s = 'a.get(b.get(1) x)y! .get(2) foo(3) myfoo(4) <foo(5) foo.foo(6) .get(7) z.get.get(8) foofoo(9)';
    const all = (it: Iterable<RegExpMatchArray>) => [...it].map((m) => [m.index, m[0]]);
    expect(all(anchored(/[\w)\]]+[!?]?\s*\.\s*get\(\d?/y, /\.\s*get\(/g, receiverStart, s))).toEqual(all(s.matchAll(/[\w)\]]+[!?]?\s*\.\s*get\(\d?/g)));
    expect(all(anchored(/(?<![<\w])\w*foo\w*\(\d/y, /foo/g, wordStart, s))).toEqual(all(s.matchAll(/(?<![<\w])\w*foo\w*\(\d/g)));
  });
});

describe('scan', () => {
  it('keeps order and respects the limit', async () => {
    let running = 0;
    let most = 0;
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, n * 3));
      running--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(most).toBe(2);
  });

  it('picks up an edit and a deleted file', async () => {
    const scan = new FlowScanner();
    const roots = [{ key: 'app', dir }];
    const file = path.join(dir, 'server.js');
    const code = (p: string) => `const app = require('express')();\napp.get('${p}', (req, res) => res.send(1));`;
    await writeFile(file, code('/one'));
    expect((await scan.scan(roots, [])).nodes.map((n) => n.label)).toEqual(['/one']);
    await writeFile(file, code('/three'));
    expect((await scan.scan(roots, [])).nodes.map((n) => n.label)).toEqual(['/three']);
    await rm(file);
    expect((await scan.scan(roots, [])).nodes).toEqual([]);
  });
});

describe('saved graph', () => {
  const graph: FlowGraph = { roots: [], nodes: [], edges: [], owners: {}, ownerIds: [], fileCount: 3 };
  const key = graphKey([{ key: 'app', dir: '/app' }], []);

  it('comes back only for the same folders and hidden paths', async () => {
    const file = path.join(dir, 'new', 'g.json');
    expect(await loadGraph(file, key)).toBeUndefined();
    expect(await new GraphSaver().save(file, key, graph)).toBe(true);
    expect(await loadGraph(file, key)).toEqual(graph);
    expect(await loadGraph(file, graphKey([{ key: 'app', dir: '/app' }], ['app/x']))).toBeUndefined();
  });

  it('is written only when it changed', async () => {
    const file = path.join(dir, 'g.json');
    await new GraphSaver().save(file, key, graph);
    const before = (await stat(file)).mtimeMs;
    const later = new GraphSaver(); // a new session
    expect(await later.save(file, key, graph)).toBe(false);
    expect((await stat(file)).mtimeMs).toBe(before);
    expect(await later.save(file, key, { ...graph, fileCount: 4 })).toBe(true);
  });

  it('ignores a damaged file', async () => {
    const file = path.join(dir, 'g.json');
    await new GraphSaver().save(file, key, graph);
    await writeFile(file, (await readFile(file, 'utf8')).slice(0, 40));
    expect(await loadGraph(file, key)).toBeUndefined();
    await writeFile(file, JSON.stringify({ key, graph: { nodes: 1 } }));
    expect(await loadGraph(file, key)).toBeUndefined();
  });
});

describe('what was not read', () => {
  it('names the language it cannot read', async () => {
    for (const f of ['a.rb', 'b.rb', 'c.cs']) await writeFile(path.join(dir, f), 'x');
    const g = await new FlowScanner().scan([{ key: 'app', dir }], []);
    expect([g.fileCount, g.unread, g.limit]).toEqual([0, { language: 'Ruby', files: 2 }, undefined]);
  });

  it('says when a project has too many files, and hiding a folder makes room', async () => {
    await mkdir(path.join(dir, 'big'));
    await mkdir(path.join(dir, 'z/deep'), { recursive: true });
    await mapLimit(Array.from({ length: 12_001 }, (_, i) => i), 64, (i) => writeFile(path.join(dir, 'big', `f${i}.ts`), ''));
    await writeFile(path.join(dir, 'z/deep/s.js'), "const app = require('express')();\napp.get('/deep', (req, res) => res.send(1));");
    const scan = new FlowScanner();
    const cut = await scan.scan([{ key: 'app', dir }], []);
    expect([cut.limit, cut.nodes.length]).toEqual([12_001, 0]);
    const all = await scan.scan([{ key: 'app', dir }], ['app/big']);
    expect([all.limit, all.nodes.map((n) => n.label)]).toEqual([undefined, ['/deep']]);
  }, 30_000);
});
