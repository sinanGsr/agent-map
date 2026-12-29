// What the user's own Claude Code offers: models, effort levels, slash commands. Asked from the program
// itself, so the menus always fit the installed version and the account. Costs no tokens. Pure.
import type { ChatInfo } from '../shared/chat';
import { isObject, objects, str } from './toolFacts';

const HINT_MAX = 160;

/** From the answer to `initialize`. */
export function parseInfo(response: unknown): ChatInfo | undefined {
  if (!isObject(response)) return undefined;
  const models = objects(response.models).flatMap((m) => {
    const value = str(m.value);
    if (!value) return [];
    const efforts = m.supportsEffort === true && Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((e): e is string => typeof e === 'string') : [];
    return [{ value, id: str(m.resolvedModel) ?? value, name: str(m.displayName) ?? value, hint: str(m.description) ?? '', efforts, auto: m.supportsAutoMode === true }];
  });
  const commands = objects(response.commands).flatMap((c) => {
    const name = str(c.name);
    return name ? [{ name, hint: (str(c.description) ?? '').slice(0, HINT_MAX), args: str(c.argumentHint) ?? '' }] : [];
  });
  return models.length || commands.length ? { models, commands } : undefined;
}

/** From the answer to `get_settings`: what is really used, whoever set it. */
export function parseApplied(response: unknown): { model?: string; effort?: string } | undefined {
  const a = isObject(response) && isObject(response.applied) ? response.applied : undefined;
  return a && { model: str(a.model), effort: str(a.effort) };
}

/** From the answer to `get_context_usage`: how full the conversation is, in percent. */
export function parseContext(response: unknown): number | undefined {
  const p = isObject(response) ? response.percentage : undefined;
  return typeof p === 'number' && Number.isFinite(p) ? Math.max(0, Math.min(100, Math.round(p))) : undefined;
}
