// Messages passed between the extension host and the webview.
// Keep this file free of imports so both sides can use it.

export interface TreeNode {
  /** Display name. Single-child folder chains are merged, e.g. "lib/src". */
  name: string;
  /** Workspace-relative path using forward slashes. "" for the root. */
  path: string;
  /** Visual weight used for the floor-plan area. Folders = sum of children. */
  weight: number;
  /** Present only for folders. */
  children?: TreeNode[];
}

/** What happened to a file within one change set. */
export type FileState = 'read' | 'edited' | 'created' | 'deleted';

/** One file's part in the shown change set. */
export interface FileActivity {
  state: FileState;
  /** Number of the last step that touched it: higher = more recent. */
  step: number;
  /** Lines added + removed over all its steps (approximate). */
  lines: number;
}

/** One step of the ordered trail, as the 3D view replays it. Mirrors `Step` in model/changeSets. */
export interface TrailStep {
  n: number;
  path: string;
  action: 'read' | 'edit' | 'create' | 'delete';
  /** Lines added + removed in this step (approximate). */
  lines: number;
}

/** [workspace-relative path, size in bytes] */
export type FileTuple = [string, number];

export type HostToWebview =
  // Full file list: sent once when the webview (re)loads. The webview builds tree and layout from it.
  | { type: 'files'; files: FileTuple[]; truncated: boolean }
  // Only what changed since the last message, debounced. Content edits are not sent:
  // tiles keep their size so the floor plan stays stable while the agent works.
  | { type: 'filesDelta'; added: FileTuple[]; removed: string[] }
  // Colors for the change set shown on the floor (the newest one unless picked in the sidebar).
  | {
      type: 'activity';
      label: string | null;
      summary: string;
      running: boolean;
      files: Record<string, FileActivity>;
      /** File of the most recent step: what the agent is on right now. */
      latest: string | null;
      /** Every step in order: drawn as the 3D path and used for replay. */
      trail: TrailStep[];
    }
  | { type: 'active'; path: string | null }
  // Paths the user hid from the floor (folders or files). The webview filters them out.
  | { type: 'hidden'; paths: string[] };

export type WebviewToHost =
  | { type: 'ready' }
  | { type: 'open'; path: string }
  | { type: 'manageHidden' };
