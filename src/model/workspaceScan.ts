import * as vscode from 'vscode';
import { excludeGlob, isExcluded } from './exclude';
import { toWorkspaceRelative } from './events';
import type { FileEntry } from './tree';

const MAX_FILES = 20_000;
const STAT_BATCH = 200;

export interface ScanResult {
  entries: FileEntry[];
  truncated: boolean;
}

/** List files (with sizes) in the workspace folder, or only below `under` (a newly created folder). */
export async function scanFiles(folder: vscode.WorkspaceFolder, under?: vscode.Uri): Promise<ScanResult> {
  const uris = await vscode.workspace.findFiles(
    new vscode.RelativePattern(under ?? folder.uri, '**/*'),
    excludeGlob(),
    MAX_FILES,
  );

  const entries: FileEntry[] = [];
  for (let i = 0; i < uris.length; i += STAT_BATCH) {
    const batch = uris.slice(i, i + STAT_BATCH);
    const stats = await Promise.all(
      batch.map((u) => Promise.resolve(vscode.workspace.fs.stat(u)).catch(() => undefined)),
    );
    batch.forEach((uri, k) => {
      const path = toWorkspaceRelative(uri.fsPath, folder.uri.fsPath);
      if (path && !isExcluded(path)) entries.push({ path, bytes: stats[k]?.size ?? 0 });
    });
  }
  return { entries, truncated: uris.length >= MAX_FILES };
}
