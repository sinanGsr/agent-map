// What a right-click on a card can hide. VS Code reads it from `data-vscode-context`. Pure: no DOM, so it is unit-tested.
import type { FlowNode } from '../../src/shared/flow';

export interface CardMenu {
  /** File key of the card's file. */
  agentMapKey?: string;
  /** Key of the folder around it, only when that is a part of the app and not most of it. */
  agentMapFolderKey?: string;
  /** It is a card, whatever can be hidden. */
  agentMapCard: true;
  /** No Cut, Copy and Paste on a card. */
  preventDefaultContextMenuItems: true;
}

/** Folders that say what kind of code is inside, not what it is about: with one of them half the map would go. */
const GENERIC = /^\(?(src|lib|app|apps|packages|pages?|screens?|views?|tabs|components?|features?|modules?|routes?|routers?|api|controllers?|handlers?|functions|server|client|backend|frontend)\)?$/i;

export function cardMenu(node: FlowNode | undefined, members?: FlowNode[]): CardMenu {
  const file = node && fileOf(node);
  const folder = file ? folderOf([file]) : folderOf((members ?? []).map(fileOf).filter((f) => f !== undefined));
  return { ...(file && { agentMapKey: file }), ...(folder && { agentMapFolderKey: folder }), agentMapCard: true, preventDefaultContextMenuItems: true };
}

/** The file without which the card is gone. */
function fileOf(n: FlowNode): string | undefined {
  // Tables: `file` may be a shared schema, or just the first code that uses the table.
  // Files (close-up): drawn because Claude changed them, hidden or not.
  if (n.kind !== 'screen' && n.kind !== 'endpoint' && n.kind !== 'job') return undefined;
  // A page that only hands on another file shows that file's code. Without that file the page would still be there, but empty.
  const file = n.id.startsWith('fe:') ? n.id.slice(3) : n.file;
  return file.includes('/') ? file : undefined;
}

/** The deepest folder with all the files in it. */
function folderOf(files: string[]): string | undefined {
  if (!files.length) return undefined;
  const [first, ...rest] = files.map((f) => f.split('/').slice(0, -1));
  let depth = first.length;
  for (const dirs of rest) {
    let same = 0;
    while (same < depth && dirs[same] === first[same]) same++;
    depth = same;
  }
  // The first part is the root alone.
  return depth < 2 || GENERIC.test(first[depth - 1]) ? undefined : first.slice(0, depth).join('/');
}
