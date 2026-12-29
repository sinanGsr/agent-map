import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { newest, versionOf } from '../src/sources/claudeCli';

describe('which Claude Code to use', () => {
  it('is the newest, compared as numbers', () => {
    expect(newest([{ path: 'terminal', version: '2.1.99' }, { path: 'editor', version: '2.1.358' }])).toBe('editor');
    expect(newest([{ path: 'terminal', version: '2.2.0' }, { path: 'editor', version: '2.1.358' }])).toBe('terminal');
  });
  it('is the first on a tie, and a known version before an unknown one', () => {
    expect(newest([{ path: 'a', version: '2.1.3' }, { path: 'b', version: '2.1.3' }])).toBe('a');
    expect(newest([{ path: 'a', version: '' }, { path: 'b', version: '2.1.3' }])).toBe('b');
    expect(newest([{ path: 'a', version: '' }])).toBe('a');
    expect(newest([])).toBeUndefined();
  });
});

describe('its version', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-map-cli-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it('comes from the folder a link points to', () => {
    mkdirSync(join(dir, 'versions'));
    writeFileSync(join(dir, 'versions/2.1.322'), '');
    symlinkSync(join(dir, 'versions/2.1.322'), join(dir, 'claude'));
    expect(versionOf(join(dir, 'claude'))).toBe('2.1.322');
  });
  it('comes from the package around it', () => {
    mkdirSync(join(dir, 'ext/resources/native-binary'), { recursive: true });
    writeFileSync(join(dir, 'ext/package.json'), JSON.stringify({ name: 'claude-code', version: '2.1.358' }));
    writeFileSync(join(dir, 'ext/resources/native-binary/claude'), '');
    expect(versionOf(join(dir, 'ext/resources/native-binary/claude'))).toBe('2.1.358');
  });
  it('is empty when nothing says it', () => expect(versionOf(join(dir, 'nowhere'))).toBe(''));
});
