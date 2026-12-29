// One list of "never on the map" paths, used by both the initial scan (as a glob)
// and the file watcher (as a predicate), so the two can never disagree.

const EXCLUDED_DIRS = [
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '.dart_tool',
  '.gradle',
  'Pods',
  '.idea',
  '.next',
  'coverage',
];

/** Our own folder: the event log changes on every tool call and must not show up as activity. */
export const AGENT_MAP_DIR = '.claude/agent-map';

/** Claude Code saves through a short-lived file, "login.tsx.tmp.9384.131831fa4c6f": not something it created or deleted. */
const SAVE_FILE = /\.tmp\.\d+\.[0-9a-f]+$/;

/** Glob for `workspace.findFiles`. */
export function excludeGlob(): string {
  const dirs = EXCLUDED_DIRS.map((d) => `**/${d}/**`);
  return `{${[...dirs, `${AGENT_MAP_DIR}/**`, '**/*.lock', '**/*.tmp.[0-9]*.*'].join(',')}}`;
}

/** Same rule as `excludeGlob`, for a workspace-relative path with forward slashes. */
export function isExcluded(relPath: string): boolean {
  if (relPath.endsWith('.lock') || SAVE_FILE.test(relPath)) return true;
  if (relPath === AGENT_MAP_DIR || relPath.startsWith(AGENT_MAP_DIR + '/')) return true;
  return relPath.split('/').some((seg) => EXCLUDED_DIRS.includes(seg));
}
