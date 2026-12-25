// Adds or removes Agent Map's entries in a Claude Code settings object.
// Pure: no `vscode` import, so it is unit-tested. Never touches entries it did not create.

export const HOOK_EVENTS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'] as const;

/** Every handler whose command contains this path is ours, and nothing else is. */
export const HOOK_SCRIPT_REL = '.claude/agent-map/hook.cjs';
export const HOOK_COMMAND = `node "$CLAUDE_PROJECT_DIR/${HOOK_SCRIPT_REL}"`;
/**
 * Tool matcher per event. Each hook run costs one Node start-up (~40-60 ms) that Claude waits for,
 * so PreToolUse runs only for Write: the one place we need "before" information (did the file exist?).
 */
const MATCHERS: Record<string, string | undefined> = { PreToolUse: 'Write', PostToolUse: '*' };

type Json = Record<string, unknown>;
interface Handler {
  type?: string;
  command?: string;
  timeout?: number;
}
interface MatcherGroup {
  matcher?: string;
  hooks?: Handler[];
}

function isOurs(h: Handler): boolean {
  return typeof h?.command === 'string' && h.command.includes(HOOK_SCRIPT_REL);
}

function hooksObject(settings: Json): Record<string, MatcherGroup[]> {
  const hooks = settings.hooks ?? {};
  if (typeof hooks !== 'object' || Array.isArray(hooks) || hooks === null) {
    throw new Error('"hooks" in the settings file is not an object; refusing to edit it.');
  }
  for (const [event, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) throw new Error(`"hooks.${event}" is not a list; refusing to edit it.`);
  }
  return hooks as Record<string, MatcherGroup[]>;
}

/** True if all four events already run our hook. */
export function hasHooks(settings: Json): boolean {
  try {
    const hooks = hooksObject(settings);
    return HOOK_EVENTS.every((ev) => (hooks[ev] ?? []).some((g) => (g.hooks ?? []).some(isOurs)));
  } catch {
    return false;
  }
}

/** Copy of `settings` with our hook added to each event that lacks it. */
export function withHooks(settings: Json): Json {
  const next = structuredClone(settings);
  const hooks = hooksObject(next);
  for (const ev of HOOK_EVENTS) {
    const list = hooks[ev] ?? [];
    if (list.some((g) => (g.hooks ?? []).some(isOurs))) continue;
    const handler: Handler = { type: 'command', command: HOOK_COMMAND, timeout: 5 };
    const matcher = MATCHERS[ev];
    list.push(matcher ? { matcher, hooks: [handler] } : { hooks: [handler] });
    hooks[ev] = list;
  }
  next.hooks = hooks;
  return next;
}

/** Copy of `settings` with every handler of ours removed, and any group or event left empty dropped. */
export function withoutHooks(settings: Json): Json {
  const next = structuredClone(settings);
  if (next.hooks === undefined) return next;
  const hooks = hooksObject(next);
  for (const [ev, list] of Object.entries(hooks)) {
    const kept = list
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) }))
      .filter((g) => g.hooks.length > 0);
    if (kept.length) hooks[ev] = kept;
    else delete hooks[ev];
  }
  if (Object.keys(hooks).length === 0) delete next.hooks;
  return next;
}

/** Keep the user's indentation style so the diff shows only our change. */
export function detectIndent(text: string): string | number {
  const m = /^([ \t]+)"/m.exec(text);
  return m ? m[1] : 2;
}

export function stringify(settings: Json, indent: string | number): string {
  return JSON.stringify(settings, null, indent) + '\n';
}
