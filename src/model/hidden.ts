// Folders (or files) the user chose to hide from the floor, e.g. ios/ and android/ in a Flutter app.
// Pure: no `vscode` import, so it is unit-tested.

/** True if `path` is a hidden entry or lies inside one. */
export function isHidden(path: string, hidden: readonly string[]): boolean {
  return hidden.some((h) => path === h || path.startsWith(h + '/'));
}

/** Add a path; drops entries it now covers, and ignores it if a parent is already hidden. */
export function addHidden(hidden: readonly string[], path: string): string[] {
  const clean = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!clean || isHidden(clean, hidden)) return [...hidden];
  return [...hidden.filter((h) => !isHidden(h, [clean])), clean].sort();
}
