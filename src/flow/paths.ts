// URL paths: bring frontend calls and backend routes to one form, then match them.

/** "GET", "POST"… or "ANY" when the code does not say. */
export type Method = string;

export interface UrlPath {
  /** Host of an absolute URL, unless it is the developer's own machine. */
  host?: string;
  /** Static segments, or "*" for a parameter. */
  segments: string[];
}

/**
 * `${API}/boats/${id}?x=1`, "/boats/:id", "/boats/{id}", "/boats/[id]", "/boats/<int:id>" all become
 * ["boats", "*"]. A leading interpolation is the base URL and is dropped.
 */
export function parseUrl(raw: string): UrlPath {
  let s = raw.trim();
  let host: string | undefined;
  const abs = /^(?:https?|wss?):\/\/([^/?#]+)/.exec(s);
  if (abs) {
    s = s.slice(abs[0].length);
    if (!/^(localhost|127\.|10\.|192\.168\.|0\.0\.0\.0|\$)/.test(abs[1])) host = abs[1].replace(/\$\{?\w*\}?/g, '*');
  }
  // Interpolations: ${...} (JS, Dart, Kotlin), $name (Dart, Kotlin), \(...) (Swift), %s / %d (Go).
  s = s.replace(/\$\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|\$\w+|\\\([^)]*\)|%[sdv]/g, '\u0001');
  if (s.startsWith('\u0001') && !abs) s = s.slice(1);
  // `/boats${query}`: an interpolation glued to a segment is a query string, not a parameter.
  s = s.replace(/([\w-])\u0001$/, '$1').replace(/[?#].*$/, '');
  const segments = s
    .split('/')
    .filter(Boolean)
    .map((seg) => (/\u0001|^:|^\{|^<|^\[|^\*|^\d+$/.test(seg) ? '*' : seg));
  return { host, segments };
}

/** One name for the hosts of a base URL: the host itself, or what "dev-api.x.com" and "api.x.com" share. */
export function sharedHost(hosts: string[]): string | undefined {
  const [first, ...rest] = [...new Set(hosts)].map((h) => h.toLowerCase().split('.').reverse());
  if (!first) return undefined;
  let same = first.length;
  for (const h of rest) while (h.slice(0, same).join('.') !== first.slice(0, same).join('.')) same--;
  // "com" or "co.uk" is not a name.
  return !rest.length || (same >= 2 && first[1].length > 3) ? first.slice(0, same).reverse().join('.') : undefined;
}

export const pathString = (segments: string[]) => '/' + segments.join('/');

/**
 * How well a call fits a route, or 0. One side may have extra leading segments: the frontend's base URL
 * often hides "/api/v1", and a backend router may be mounted under a prefix we could not see.
 */
export function matchScore(call: string[], route: string[]): number {
  const [short, long] = call.length <= route.length ? [call, route] : [route, call];
  if (short.length === 0) return long.length === 0 ? 1 : 0;
  const skip = long.length - short.length;
  if (skip > 3 || long.slice(0, skip).includes('*')) return 0;
  let statics = 0;
  for (let i = 0; i < short.length; i++) {
    const a = short[i];
    const b = long[i + skip];
    if (a !== '*' && b !== '*') {
      if (a.toLowerCase() !== b.toLowerCase()) return 0;
      statics++;
    }
  }
  if (statics === 0) return 0;
  const prefix = long.slice(0, skip);
  // "/api/v1" in front is normal; "/admin" in front probably means a different route.
  const odd = prefix.filter((p) => !/^(api|rest|v\d+)$/i.test(p)).length;
  return statics * 10 - odd * 6 - skip + (call.length === route.length ? 5 : 0);
}

/** Best route for a call, or undefined when nothing fits or two different routes fit equally well. */
export function bestRoute<T extends { method: Method; segments: string[] }>(
  method: Method,
  segments: string[],
  routes: T[],
): T | undefined {
  let best: T | undefined;
  let top = 0;
  let tie = false;
  for (const r of routes) {
    if (method !== 'ANY' && r.method !== 'ANY' && r.method !== method) continue;
    const score = matchScore(segments, r.segments);
    if (score <= 0 || score < top) continue;
    tie = score === top && !!best && pathString(best.segments) !== pathString(r.segments);
    top = score;
    best = r;
  }
  return tie ? undefined : best;
}
