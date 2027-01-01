import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ program: '' }));
vi.mock('../src/sources/claudeCli', () => ({ findClaude: () => fake.program })); // never the real one: it costs tokens

import { ChatSession } from '../src/chat/session';

describe.skipIf(process.platform === 'win32')('the process', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'agent-map-'));
    fake.program = path.join(dir, 'claude');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (script: string) => {
    writeFileSync(fake.program, `#!${process.execPath}\n${script}`);
    chmodSync(fake.program, 0o755);
    const lines: string[] = [];
    return new Promise<{ lines: string[]; error?: string }>((done) => new ChatSession({ dirs: [dir], mode: 'ask', onLine: (l) => lines.push(l), onExit: (error) => done({ lines, error }) }));
  };

  it('puts characters and lines together that were cut between two pieces', async () => {
    const { lines, error } = await run(`
      const all = Buffer.from('{"a":"é日😀"}\\nnot json\\n');
      let i = 0;
      const next = () => i < all.length ? process.stdout.write(all.subarray(i, ++i), () => setTimeout(next)) : process.exit(0);
      next();`);
    expect(lines).toEqual(['{"a":"é日😀"}', 'not json']);
    expect(error).toBeUndefined();
  });

  it('is over when the program died, although something it started still holds the output open', async () => {
    const started = Date.now();
    const { lines, error } = await run(`
      require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit' });
      process.stdout.write('last\\n');
      console.error('crashed');
      setTimeout(() => process.exit(3), 100);`);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(lines).toEqual(['last']);
    expect(error).toBe('crashed');
  });
});
