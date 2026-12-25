// Pure tree-building logic (no `vscode` import) so it can be unit-tested.
// Runs in the webview: the host sends a flat file list, the webview derives tree and layout.
import type { TreeNode } from '../shared/messages';

export interface FileEntry {
  /** Workspace-relative path with forward slashes. */
  path: string;
  /** Size in bytes. */
  bytes: number;
}

/**
 * Area weight for one file. Log scale so one huge generated file does not
 * swallow the whole floor plan, while tiny files stay visible.
 */
export function fileWeight(bytes: number): number {
  return 1 + Math.log2(1 + Math.max(0, bytes) / 256);
}

/** Build a folder tree from a flat list of files. */
export function buildTree(files: FileEntry[]): TreeNode {
  const root: TreeNode = { name: '', path: '', weight: 0, children: [] };
  // Folder lookup by path: keeps building linear even for folders with thousands of files.
  const folders = new Map<string, TreeNode>([['', root]]);

  for (const file of files) {
    const parts = file.path.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    let node = root;
    let path = '';
    for (let i = 0; i < parts.length - 1; i++) {
      path = path ? `${path}/${parts[i]}` : parts[i];
      let child = folders.get(path);
      if (!child) {
        child = { name: parts[i], path, weight: 0, children: [] };
        node.children!.push(child);
        folders.set(path, child);
      }
      node = child;
    }
    node.children!.push({
      name: parts[parts.length - 1],
      path: parts.join('/'),
      weight: fileWeight(file.bytes),
    });
  }

  sumWeights(root);
  return collapseChains(root);
}

function sumWeights(node: TreeNode): number {
  if (!node.children) return node.weight;
  node.weight = node.children.reduce((s, c) => s + sumWeights(c), 0);
  return node.weight;
}

/** Merge folders that contain exactly one sub-folder: "lib" > "src" becomes "lib/src". */
function collapseChains(node: TreeNode): TreeNode {
  if (!node.children) return node;
  node.children = node.children.map(collapseChains);
  if (node.path !== '' && node.children.length === 1 && node.children[0].children) {
    const only = node.children[0];
    return { ...only, name: `${node.name}/${only.name}` };
  }
  return node;
}
