// The folders of the map, and the way from a path on disk to a file key ("<root>/<path>") and back.
// Pure: no `vscode` import, so it is unit-tested.
import * as path from 'node:path';
import type { ScanRoot } from './scan';

export function rootsOf(dirs: string[]): ScanRoot[] {
  const out: ScanRoot[] = [];
  for (const dir of dirs) {
    // A folder inside another one is already covered.
    if (dirs.some((d) => d !== dir && dir.startsWith(d + path.sep)) || out.some((r) => r.dir === dir)) continue;
    let key = path.basename(dir);
    for (let i = 2; out.some((r) => r.key === key); i++) key = `${path.basename(dir)}-${i}`;
    out.push({ key, dir });
  }
  return out;
}

export function relIn(root: ScanRoot, abs: string): string | undefined {
  return abs.startsWith(root.dir + path.sep) ? abs.slice(root.dir.length + 1).split(path.sep).join('/') : undefined;
}

export function keyOfPath(roots: ScanRoot[], abs: string): string | undefined {
  for (const root of roots) {
    const rel = relIn(root, abs);
    if (rel !== undefined) return `${root.key}/${rel}`;
  }
  return undefined;
}
