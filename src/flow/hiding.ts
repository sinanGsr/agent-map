// What the user hid, as the scan wants it, and back: stored paths are relative to the first workspace folder,
// the map speaks in file keys ("<root>/<path>"). Pure: no `vscode` import, so it is unit-tested.
import * as path from 'node:path';
import { keyOfPath } from './roots';
import type { ScanRoot } from './scan';

/** The workspace folder as a key: a root of its own, or a folder inside of a linked one that contains it. */
function folderKey(roots: ScanRoot[], folder: string): string | undefined {
  return roots.find((r) => r.dir === folder)?.key ?? keyOfPath(roots, folder);
}

/** Stored paths -> file keys for the scan. */
export function hiddenKeys(roots: ScanRoot[], folder: string, hidden: readonly string[]): string[] {
  const base = folderKey(roots, folder);
  return base === undefined ? [] : hidden.map((h) => `${base}/${h}`);
}

/** File key -> the path to store. Undefined for what is not inside the workspace folder: there is no way to store it. */
export function pathOfKey(roots: ScanRoot[], folder: string, key: string): string | undefined {
  const base = folderKey(roots, folder);
  // The key comes from a webview, so not even its type is certain.
  if (base === undefined || typeof key !== 'string' || !key.startsWith(base + '/')) return undefined;
  const rel = key.slice(base.length + 1);
  // addHidden turns "\" into "/", so a path with one would hide something else than it says.
  if (rel.includes('\\') || rel.includes('\0') || path.win32.isAbsolute(rel)) return undefined;
  return rel.split('/').some((s) => s === '' || s === '.' || s === '..') ? undefined : rel;
}
