// RTK Query describes an API as data: `getMe: build.query({ query: () => '/users/me' })`. The screens never see that
// name, only a hook made from it, `useGetMeQuery`. This finds the endpoints, their addresses and those hooks.
import { matchBracket, whole } from './text';

export interface RtkEndpoint {
  name: string;
  /** What the rest of the code calls it: the generated hooks. */
  hooks: string[];
  start: number;
  end: number;
  /** One per HTTP method: `method: saved ? 'PUT' : 'DELETE'` are two. */
  calls: { pos: number; method: string; url: string }[];
}

const ENDPOINT = /\b(\w+)\s*:\s*\w+\.(query|mutation|infiniteQuery)\s*(?=[<(])/g;
const KIND: Record<string, string> = { query: 'Query', mutation: 'Mutation', infiniteQuery: 'InfiniteQuery' };
const TEXT = `(?:'([^'\\n]*)'|"([^"\\n]*)"|\`([^\`]*)\`)`;

/** `code` and `mask` as `clean` gives them: same positions, and in `mask` the strings are blank. */
export function rtkEndpoints(code: string, mask: string): RtkEndpoint[] {
  if (!/\b(?:createApi|injectEndpoints)\s*\(/.test(mask)) return [];
  const out: RtkEndpoint[] = [];
  for (const m of mask.matchAll(ENDPOINT)) {
    const open = afterTypes(mask, m.index + m[0].length);
    if (mask[open] !== '(') continue;
    const end = matchBracket(mask, open);
    const big = m[1][0].toUpperCase() + m[1].slice(1) + KIND[m[2]];
    out.push({ name: m[1], hooks: [`use${big}`, `useLazy${big}`], start: m.index, end, calls: request(code, mask, open, end) });
  }
  return out;
}

/** Past `<Page<Claim>, { id: string }, () => void>`. */
function afterTypes(mask: string, at: number): number {
  if (mask[at] !== '<') return at;
  let depth = 0;
  for (let i = at; i < mask.length; i++) {
    if (mask[i] === '<') depth++;
    else if (mask[i] === '>' && mask[i - 1] !== '=' && --depth === 0) return i + 1 + /^\s*/.exec(mask.slice(i + 1, i + 50))![0].length;
  }
  return at;
}

/** What its `query` function gives back: an address, or an object with `url` and `method`. */
function request(code: string, mask: string, open: number, end: number): RtkEndpoint['calls'] {
  const start = member(mask, open, end);
  if (start < 0) return [];
  const stop = memberEnd(mask, start, end);
  const body = code.slice(start, stop);
  const named = new RegExp(`\\burl\\s*:\\s*(?:[\\w.]+\\s*\\+\\s*)?${TEXT}`).exec(body);
  const found = named ?? new RegExp(`(?:=>|\\breturn\\b)[\\s(]*${TEXT}`).exec(body);
  const text = found && (found[1] ?? found[2] ?? found[3]);
  if (!text) return [];
  const raw = whole(body, mask.slice(start, stop), text, found.index + found[0].length);
  // `users/me` is fine here: the base address is put in front of it.
  const url = /^(?:https?:|\/|\$)/.test(raw) ? raw : `/${raw}`;
  const how = /\bmethod\s*:([^,}]*)/.exec(body);
  const verbs = [...(how?.[1].matchAll(/['"](get|post|put|patch|delete)['"]/gi) ?? [])];
  if (!verbs.length) return [{ pos: start, method: how ? 'ANY' : 'GET', url }];
  return verbs.map((v) => ({ pos: start, method: v[1].toUpperCase(), url }));
}

/** Where the member `query` of the endpoint itself starts: not a `query` somewhere deeper. */
function member(mask: string, open: number, end: number): number {
  for (const m of mask.slice(open, end).matchAll(/\bquery\s*[:(]/g)) {
    let depth = 0;
    for (let i = open; i < open + m.index; i++) depth += '([{'.includes(mask[i]) ? 1 : ')]}'.includes(mask[i]) ? -1 : 0;
    if (depth === 2) return open + m.index; // inside "({"
  }
  return -1;
}

function memberEnd(mask: string, start: number, end: number): number {
  let depth = 0;
  for (let i = start; i < end; i++) {
    if ('([{'.includes(mask[i])) depth++;
    else if (')]}'.includes(mask[i])) {
      if (--depth < 0) return i;
    } else if (mask[i] === ',' && depth === 0) return i;
  }
  return end;
}
