// Low-level text handling for the analyzer. We use regexes instead of real parsers (small, fast, one
// approach for all languages), and that only works if comments and strings cannot confuse them.

export type Lang = 'js' | 'dart' | 'go' | 'py' | 'jvm' | 'swift' | 'php' | 'sql' | 'prisma';

export interface Cleaned {
  /** Comments blanked out. Same length as the input, so positions stay valid. */
  code: string;
  /** Comments AND string contents blanked out: safe for matching brackets and identifiers. */
  mask: string;
  /** Every string literal: position of its first character inside the quotes, and its text. */
  strings: { pos: number; text: string }[];
}

const isWord = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95;

const enum Ch { Newline = 10, Quote = 34, Hash = 35, Apostrophe = 39, Open = 40, Close = 41, Star = 42, Comma = 44, Dash = 45, Slash = 47, Colon = 58, SquareOpen = 91, SquareClose = 93, Backtick = 96, CurlyOpen = 123, CurlyClose = 125 }

export function clean(src: string, lang: Lang): Cleaned {
  // Built from whole slices, not character by character: this runs over every byte of the repo.
  const code: string[] = [];
  const mask: string[] = [];
  const strings: Cleaned['strings'] = [];
  const n = src.length;
  const hash = lang === 'py' || lang === 'php';
  const slashes = lang !== 'py' && lang !== 'sql';

  /** Up to here `code` and `mask` are written. */
  let codeDone = 0;
  let maskDone = 0;
  const comment = (a: number, b: number) => {
    const blank = src.slice(a, b).replace(/[^\n]+/g, (x) => ' '.repeat(x.length));
    code.push(src.slice(codeDone, a), blank);
    mask.push(src.slice(maskDone, a), blank);
    codeDone = maskDone = b;
  };

  let i = 0;
  while (i < n) {
    const c = src.charCodeAt(i);
    if (
      (slashes && c === Ch.Slash && src.charCodeAt(i + 1) === Ch.Slash && src.charCodeAt(i - 1) !== Ch.Colon) || // "://" in JSX text is not a comment
      (hash && c === Ch.Hash) ||
      (lang === 'sql' && c === Ch.Dash && src.charCodeAt(i + 1) === Ch.Dash)
    ) {
      let e = src.indexOf('\n', i);
      if (e < 0) e = n;
      comment(i, e);
      i = e;
    } else if (lang !== 'py' && c === Ch.Slash && src.charCodeAt(i + 1) === Ch.Star) {
      let e = src.indexOf('*/', i + 2);
      e = e < 0 ? n : e + 2;
      comment(i, e);
      i = e;
    } else if (c === Ch.Quote || c === Ch.Backtick || (c === Ch.Apostrophe && !(lang === 'js' && isWord(src.charCodeAt(i - 1))))) {
      // An apostrophe after a letter ("don't" in JSX text) is not a string.
      const triple = c !== Ch.Backtick && src.charCodeAt(i + 1) === c && src.charCodeAt(i + 2) === c && lang !== 'js';
      const quote = triple ? src[i].repeat(3) : src[i];
      const start = i + quote.length;
      const end = stringEnd(src, start, quote, lang);
      strings.push({ pos: start, text: src.slice(start, end) });
      const stop = Math.min(end, n);
      if (stop > start) {
        mask.push(src.slice(maskDone, start), ' '.repeat(stop - start));
        maskDone = stop;
      }
      i = end + quote.length;
    } else if (lang === 'js' && c === Ch.Slash && regexCanStart(src, i)) {
      // /[('"]/g: brackets and quotes in a regex would throw off everything after it. Only the slashes stay.
      const end = regexEnd(src, i);
      if (end < 0) i++;
      else {
        const blank = ' '.repeat(end - i - 1);
        code.push(src.slice(codeDone, i + 1), blank);
        mask.push(src.slice(maskDone, i + 1), blank);
        codeDone = maskDone = end;
        i = end + 1;
      }
    } else i++;
  }
  code.push(src.slice(codeDone));
  mask.push(src.slice(maskDone));
  return { code: code.join(''), mask: mask.join(''), strings };
}

/** A slash after a value divides; after an operator or a keyword it starts a regex. `</b>` and `/>` are JSX. */
function regexCanStart(src: string, at: number): boolean {
  let i = at - 1;
  while (i >= 0 && (src[i] === ' ' || src[i] === '\t' || src[i] === '\n' || src[i] === '\r')) i--;
  if (i < 0) return true;
  const prev = src[i];
  if (src[at + 1] === ' ' && !'(,='.includes(prev)) return false; // "per: / month" in JSX text
  if (prev === '{') return !/[a-z]/.test(src[at + 1] ?? ''); // Svelte: {/if}
  if (prev === '>') return src[i - 1] === '=';
  if ('(,=:[!&|?;+*%~^'.includes(prev)) return true;
  if (!isWord(src.charCodeAt(i))) return false;
  return /(?:^|[^\w$.])(?:return|typeof|case|in|of|delete|void|throw|await|yield)$/.test(src.slice(Math.max(0, i - 10), i + 1));
}

/** Position of the slash that ends the regex, or -1 if this is no regex after all. */
function regexEnd(src: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < src.length && src[i] !== '\n'; i++) {
    const c = src[i];
    if (c === '\\') i++;
    else if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) return i > start + 1 && /^[dgimsuvy]*(?![\w$])/.test(src.slice(i + 1, i + 10)) ? i : -1;
  }
  return -1;
}

function stringEnd(src: string, start: number, quote: string, lang: Lang): number {
  const multiline = quote.length === 3 || quote === '`';
  const raw = quote === '`' && lang === 'go';
  let i = start;
  while (i < src.length) {
    if (!raw && src[i] === '\\') i += 2;
    else if (src.startsWith(quote, i)) return i;
    else if (!multiline && src[i] === '\n') return i; // unterminated: recover at the line end
    else if (quote === '`' && lang === 'js' && src.startsWith('${', i)) i = interpolationEnd(src, i + 2);
    else i++;
  }
  return src.length;
}

/** Skip `${ ... }`, which may itself contain template literals. */
function interpolationEnd(src: string, start: number): number {
  let depth = 1;
  let i = start;
  while (i < src.length && depth > 0) {
    const c = src[i];
    if (c === '`') i = stringEnd(src, i + 1, '`', 'js');
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    i++;
  }
  return i;
}

const opens = (c: number) => c === Ch.Open || c === Ch.SquareOpen || c === Ch.CurlyOpen;
const closes = (c: number) => c === Ch.Close || c === Ch.SquareClose || c === Ch.CurlyClose;

/** Position just after the bracket that closes the one at `open`. */
export function matchBracket(mask: string, open: number): number {
  let depth = 0;
  for (let i = open; i < mask.length; i++) {
    const c = mask.charCodeAt(i);
    if (opens(c)) depth++;
    else if (closes(c) && --depth <= 0) return i + 1;
  }
  return mask.length;
}

/** Split the arguments of the call whose "(" is at `open`. */
export function callArgs(mask: string, open: number): { start: number; end: number }[] {
  const close = matchBracket(mask, open) - 1;
  const out: { start: number; end: number }[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < close; i++) {
    const c = mask.charCodeAt(i);
    if (opens(c)) depth++;
    else if (closes(c)) depth--;
    else if (c === Ch.Comma && depth === 0) {
      out.push({ start, end: i });
      start = i + 1;
    }
  }
  if (mask.slice(start, close).trim()) out.push({ start, end: close });
  return out;
}

/** What is glued to the string that ends just before `at`: ` + id + '/photos'` -> "${x}/photos". */
function glued(code: string, mask: string, at: number): string {
  let out = '';
  for (let n = 0; n < 12; n++) {
    const plus = /^\s*\+(?![+=])\s*/.exec(mask.slice(at, at + 200));
    if (!plus) break;
    at += plus[0].length;
    const quote = mask[at];
    if (quote === "'" || quote === '"' || quote === '`') {
      const end = mask.indexOf(quote, at + 1); // what is between the quotes is blank
      if (end < 0) break;
      out += code.slice(at + 1, end);
      at = end + 1;
      continue;
    }
    const start = at;
    while (at < mask.length && at < start + 400 && !'+,;:?)]}\n'.includes(mask[at])) at = opens(mask.charCodeAt(at)) ? matchBracket(mask, at) : at + 1;
    if (at === start) break;
    out += '${x}';
  }
  return out;
}

/** The whole address of which a regex found `text`, with its closing quote just before `at`: templates in a template
 *  cut that short, and `'/boats/' + id` goes on. */
export function whole(code: string, mask: string, text: string, at: number): string {
  if (code[at - 1] === '`') {
    const start = at - 1 - text.length;
    const end = mask.indexOf('`', start);
    if (end >= at) {
      text = code.slice(start, end);
      at = end + 1;
    }
  }
  return text + glued(code, mask, at);
}

/** Fast position -> 1-based line. */
export function lineCounter(src: string): (pos: number) => number {
  const starts = [0];
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) starts.push(i + 1);
  return (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

export function identifiers(mask: string): string[] {
  return [...new Set(mask.match(/[A-Za-z_]\w{2,}/g) ?? [])];
}

/**
 * All matches of `re` (sticky), tried only where they can start: at the beginning of the word around each hit of
 * `anchor`. Same result as a global search, but a heavy pattern is not started at every letter of the file.
 * `before` walks from a hit back to the start of the match, or returns -1.
 */
export function* anchored(re: RegExp, anchor: RegExp, before: (s: string, hit: number, from: number) => number, s: string): Generator<RegExpExecArray> {
  let from = 0;
  let tried = -1;
  anchor.lastIndex = 0;
  for (let hit = anchor.exec(s); hit; hit = anchor.exec(s)) {
    const at = before(s, hit.index, from);
    if (at < from || at === tried) continue;
    tried = re.lastIndex = at;
    const m = re.exec(s);
    if (!m) continue;
    from = at + m[0].length;
    yield m;
  }
}

/** Start of the word that contains `hit`, or -1 if that word began before `from`. */
export function wordStart(s: string, hit: number, from: number): number {
  let i = hit;
  while (i > 0 && isWord(s.charCodeAt(i - 1))) i--;
  return i < from ? -1 : i;
}

/** `hit` is the dot in `(…)]name ? .get`: start of what it is called on, or -1. */
export function receiverStart(s: string, hit: number, from: number): number {
  let i = hit;
  while (i > from && /\s/.test(s[i - 1])) i--;
  if (i > from && (s[i - 1] === '?' || s[i - 1] === '!')) i--;
  const end = i;
  while (i > from && (isWord(s.charCodeAt(i - 1)) || s[i - 1] === ')' || s[i - 1] === ']')) i--;
  return i === end ? -1 : i;
}
