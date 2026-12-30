// Colours code well enough to read a change: comments, strings, keywords and numbers. Not a parser, and wrong now
// and then, but it never loses or changes a character. It works line by line; what is still open at the end of a
// line (a block comment, a template string) is handed to the next one.

export type TokenKind = 'plain' | 'comment' | 'string' | 'keyword' | 'number';
export interface Token {
  kind: TokenKind;
  text: string;
}
/** What is still open, innermost first; null: nothing. Never changed once made, so lines can share it. */
export interface Open {
  readonly kind: 'comment' | 'string' | 'code' | 'tag';
  /** The language inside. */
  readonly lang: Language;
  /** What ends it: "*" + "/", a quote, "}", ">". */
  readonly close: string;
  readonly quote?: Quote;
  /** Brackets or nested comments that were opened inside. */
  readonly depth: number;
  readonly up: Open | null;
}

interface Quote {
  open: string;
  /** Only if it may run over several lines; others end with their line, so one stray ' cannot colour the whole file. */
  long?: boolean;
  /** No backslash escapes. */
  raw?: boolean;
  /** Starts code inside the string: `${`. */
  code?: string;
}
export interface Language {
  words: Set<string>;
  line: string[];
  block?: [open: string, close: string];
  /** Block comments can hold block comments. */
  nested?: boolean;
  quotes: Quote[];
  upper?: boolean;
  /** Things that need their own rule. */
  special?: 'js' | 'html' | 'css' | 'yaml';
}

const set = (words: string) => new Set(words.split(' '));
const C = { line: ['//'], block: ['/*', '*/'] as [string, string] };
const pair = (more: Partial<Quote> = {}): Quote[] => [{ open: '"', ...more }, { open: "'", ...more }];

const JS: Language = { ...C, special: 'js', quotes: [{ open: '`', long: true, code: '${' }, ...pair()],
  words: set('abstract any as async await boolean break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface is keyof let namespace never new null number object of override private protected public readonly return satisfies set static string super switch symbol this throw true try type typeof undefined unknown var void while with yield') };
const DART: Language = { ...C, nested: true, quotes: [...["'''", '"""'].map((open) => ({ open, long: true, code: '${' })), ...pair({ code: '${' })],
  words: set('abstract as assert async await base bool break case catch class const continue covariant default deferred do double dynamic else enum export extends extension external factory false final finally for Function get hide if implements import in int interface is late library mixin new null num Object on operator part required rethrow return sealed set show static String super switch sync this throw true try typedef var void when while with yield') };
const PYTHON: Language = { line: ['#'], quotes: [{ open: '"""', long: true }, { open: "'''", long: true }, ...pair()],
  words: set('and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda match None nonlocal not or pass raise return self True try while with yield') };
const GO: Language = { ...C, quotes: [{ open: '`', long: true, raw: true }, ...pair()],
  words: set('any bool break byte case chan const continue default defer else error fallthrough false float32 float64 for func go goto if import int int32 int64 interface map nil package range return rune select string struct switch true type uint uint64 var') };
const JAVA: Language = { ...C, quotes: [{ open: '"""', long: true }, ...pair()],
  words: set('abstract assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for if implements import instanceof int interface long native new null package permits private protected public record return sealed short static super switch synchronized this throw throws transient true try var void volatile while yield') };
const KOTLIN: Language = { ...C, nested: true, quotes: [{ open: '"""', long: true, raw: true, code: '${' }, { open: '"', code: '${' }, { open: "'" }],
  words: set('abstract actual annotation as break by catch class companion const constructor continue crossinline data do else enum expect external false final finally for fun get if import in infix init inline inner interface internal is lateinit null object open operator out override package private protected public reified return sealed set super suspend tailrec this throw true try typealias val var vararg when where while') };
const SWIFT: Language = { ...C, nested: true, quotes: [{ open: '"""', long: true, code: '\\(' }, { open: '"', code: '\\(' }],
  words: set('actor any as associatedtype async await break case catch class continue convenience default defer deinit do else enum extension fallthrough false fileprivate final for func get guard if import in indirect init inout internal is lazy let mutating nil open operator override private protocol public repeat required rethrows return self Self set some static struct subscript super switch throw throws true try typealias unowned var weak where while') };
const PHP: Language = { line: ['//', '#'], block: C.block, quotes: [{ open: '"', code: '{$' }, { open: "'" }],
  words: set('abstract and array as bool break callable case catch class clone const continue declare default do echo else elseif empty enum extends false final finally float fn for foreach function global if implements include include_once instanceof int interface isset match mixed namespace new null or parent print private protected public readonly require require_once return self static string switch throw trait true try unset use var void while yield') };
const SQL: Language = { line: ['--'], block: C.block, upper: true, quotes: pair({ raw: true }),
  words: set('ADD ALL ALTER AND AS ASC AUTO_INCREMENT AUTOINCREMENT BEGIN BETWEEN BIGINT BIGSERIAL BOOLEAN BY CASCADE CASE CHECK COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS DATABASE DATE DECIMAL DEFAULT DELETE DESC DISTINCT DO DROP ELSE END ENUM EXISTS FALSE FOR FOREIGN FROM FULL FUNCTION GRANT GROUP HAVING IF ILIKE IN INDEX INNER INSERT INT INTEGER INTO IS JOIN JSON JSONB KEY LEFT LIKE LIMIT NOT NULL NUMERIC OFFSET ON OR ORDER OUTER POLICY PRIMARY REAL REFERENCES RETURNING RETURNS RIGHT ROLLBACK SCHEMA SELECT SERIAL SET TABLE TEXT THEN TIMESTAMP TIMESTAMPTZ TO TRIGGER TRUE UNION UNIQUE UPDATE USING UUID VALUES VARCHAR VIEW WHEN WHERE WITH') };
const JSON_: Language = { ...C, quotes: [{ open: '"' }], words: set('true false null') };
const CSS: Language = { line: [], block: C.block, quotes: pair(), special: 'css', words: set('!important') };
const HTML: Language = { line: [], block: ['<!--', '-->'], quotes: [], special: 'html', words: new Set() };
/** Inside <tag …>: values are strings and may run over several lines. */
const TAG: Language = { line: [], quotes: pair({ long: true, raw: true }), words: new Set() };
const YAML: Language = { line: [], quotes: pair(), special: 'yaml', words: set('true false null yes no') };
const PRISMA: Language = { line: ['//'], quotes: [{ open: '"' }], words: set('model enum datasource generator type String Int BigInt Float Decimal Boolean DateTime Json Bytes true false') };
const PLAIN: Language = { line: [], quotes: [], words: new Set() };

const ENDINGS: [string, Language][] = [
  ['js jsx ts tsx mjs cjs mts cts', JS], ['dart', DART], ['py pyi', PYTHON], ['go', GO], ['java', JAVA], ['kt kts', KOTLIN], ['swift', SWIFT],
  ['php', PHP], ['sql', SQL], ['json jsonc json5 arb', JSON_], ['css scss less', CSS], ['html htm vue svelte xml svg', HTML], ['yaml yml', YAML], ['prisma', PRISMA],
];
const BY_ENDING = new Map(ENDINGS.flatMap(([endings, lang]) => endings.split(' ').map((e) => [e, lang] as const)));

export const languageOf = (name: string): Language => BY_ENDING.get(name.slice(name.lastIndexOf('.') + 1).toLowerCase()) ?? PLAIN;

const SPACE = /\s+/y;
const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const CSS_WORD = /[@!]?-*[a-zA-Z_][\w-]*/y;
const NUMBER = /0[xXbBoO][\da-fA-F_]+n?|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?[a-zA-Z%]*/y;
const COLOR = /#[\da-fA-F]{3,8}(?![\w-])/y;
const REGEX = /\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[])+\/[a-z]*/y;
const TAG_START = /<\/?([a-zA-Z][\w:.-]*)/y;
const YAML_KEY = /[\w.$/-]+(?=\s*:(?:\s|$))/y;
/** A slash after one of these words starts a regular expression, not a division. */
const BEFORE_REGEX = /(?:^|[^\w$.])(?:return|typeof|case|in|of|else|do|void|delete|throw|await|yield)$/;

/** One line. `open` is what the line before left open. */
export function tokenize(line: string, lang: Language, open: Open | null): { tokens: Token[]; open: Open | null } {
  const tokens: Token[] = [];
  let pos = 0;
  // Once one without an end was seen, looking again and again would be slow; so would very long (minified) lines.
  let noRegex = line.length > 20_000;
  let solid: { end: number; kind: TokenKind } | null = null; // the last thing that was not a space
  const take = (kind: TokenKind, end: number) => {
    if (end <= pos) return;
    const last = tokens[tokens.length - 1];
    if (last?.kind === kind) last.text += line.slice(pos, end);
    else tokens.push({ kind, text: line.slice(pos, end) });
    pos = end;
    if (kind !== 'plain' || line[end - 1].trim()) solid = { end, kind };
  };
  const found = (rule: RegExp) => {
    rule.lastIndex = pos;
    return rule.exec(line);
  };
  const enter = (kind: Open['kind'], inside: Language, close: string, quote?: Quote) => (open = { kind, lang: inside, close, quote, depth: 0, up: open });
  const deeper = (by: number) => (open = { ...open!, depth: open!.depth + by });

  while (pos < line.length) {
    const here: Language = open?.lang ?? lang;
    if (open?.kind === 'comment') {
      let end = line.indexOf(open.close, pos);
      const inner = here.nested ? line.indexOf(here.block![0], pos) : -1;
      if (inner >= 0 && (end < 0 || inner < end)) {
        take('comment', inner + here.block![0].length);
        deeper(1);
        continue;
      }
      if (end >= 0) end += open.close.length;
      take('comment', end < 0 ? line.length : end);
      if (end >= 0) open.depth ? deeper(-1) : (open = open.up);
      continue;
    }
    if (open?.kind === 'string') {
      const { code, raw } = open.quote!;
      let end = pos;
      for (; end < line.length; end++) {
        if (code && line.startsWith(code, end)) break;
        if (line.startsWith(open.close, end)) break;
        if (!raw && line[end] === '\\') end++;
      }
      end = Math.min(end, line.length);
      if (end < line.length && code && line.startsWith(code, end)) {
        take('string', end + code.length);
        enter('code', here, code.endsWith('(') ? ')' : '}');
      } else if (end < line.length) {
        take('string', end + open.close.length);
        open = open.up;
      } else take('string', end);
      continue;
    }

    // ---------- code ----------
    const c = line[pos];
    const space = found(SPACE);
    if (space) {
      take('plain', pos + space[0].length);
      continue;
    }
    // Code inside a string or a <script> ends here?
    if (open?.close === c && open.kind !== 'tag') {
      if (open.depth) {
        take('plain', pos + 1);
        deeper(-1);
      } else {
        take('string', pos + 1); // the } of `${…}` belongs to the string
        open = open.up;
      }
      continue;
    }
    if (open?.kind === 'code' && open.close.length === 1 && c === (open.close === ')' ? '(' : '{')) {
      take('plain', pos + 1);
      deeper(1);
      continue;
    }
    if (open?.kind === 'code' && open.close.startsWith('</') && line.startsWith(open.close, pos)) {
      open = open.up;
      continue;
    }
    if (open?.kind === 'tag' && c === '>') {
      const inside = open.close;
      take('keyword', pos + 1);
      open = open.up;
      // The code of a page is code too.
      if (inside && !line.slice(0, pos).endsWith('/>')) enter('code', inside === '</script' ? JS : CSS, inside);
      continue;
    }

    if (here.line.some((mark) => line.startsWith(mark, pos)) && !(here === PHP && line[pos + 1] === '[')) {
      take('comment', line.length);
      continue;
    }
    if (here.special === 'yaml' && c === '#' && (!pos || line[pos - 1] === ' ')) {
      take('comment', line.length);
      continue;
    }
    if (here.block && line.startsWith(here.block[0], pos)) {
      take('comment', pos + here.block[0].length);
      enter('comment', here, here.block[1]);
      continue;
    }
    // In YAML an apostrophe within a word is only that: don't.
    const quote = here.special === 'yaml' && pos && !/[\s[{,:-]/.test(line[pos - 1]) ? undefined : here.quotes.find((q) => line.startsWith(q.open, pos));
    if (quote) {
      take('string', pos + quote.open.length);
      enter('string', here, quote.open, quote);
      continue;
    }
    if (here.special === 'js' && c === '/' && !noRegex && line[pos - 1] !== '<' && !dividing(line, solid)) {
      const regex = found(REGEX);
      noRegex = !regex;
      if (regex) {
        take('string', pos + regex[0].length);
        continue;
      }
    }
    if (here.special === 'html') {
      const tag = found(TAG_START);
      if (tag) {
        const name = tag[0].slice(1).toLowerCase();
        take('keyword', pos + tag[0].length);
        enter('tag', TAG, name === 'script' || name === 'style' ? `</${name}` : '');
      } else take('plain', nextTag(line, pos));
      continue;
    }
    const number = (here.special === 'css' && found(COLOR)) || found(NUMBER);
    if (number) {
      take('number', pos + number[0].length);
      continue;
    }
    const key = here.special === 'yaml' && found(YAML_KEY);
    if (key) {
      take('keyword', pos + key[0].length);
      continue;
    }
    const word = found(here.special === 'css' ? CSS_WORD : WORD);
    if (word) {
      const text = word[0];
      // map.delete(x) is a method here, not the keyword.
      const known = here.words.has(here.upper ? text.toUpperCase() : text) || (here.special === 'css' && text[0] === '@');
      take(known && !(line[pos - 1] === '.' && line[pos - 2] !== '.') ? 'keyword' : 'plain', pos + text.length);
      continue;
    }
    take('plain', pos + 1);
  }

  // A short string ends with its line, and all that was opened inside it.
  for (let o = open; o; o = o.up) if (o.kind === 'string' && !o.quote!.long) open = o.up;
  return { tokens, open };
}

/** Is the "/" that comes now a division? It is after a name, a number or a closing bracket. */
function dividing(line: string, before: { end: number; kind: TokenKind } | null): boolean {
  if (!before) return false;
  if (before.kind === 'string' || before.kind === 'number') return true;
  const end = line.slice(Math.max(0, before.end - 12), before.end);
  return /[\p{L}\p{N}_$)\]}]$/u.test(end) && !BEFORE_REGEX.test(end);
}

function nextTag(line: string, pos: number): number {
  const at = line.indexOf('<', pos + 1);
  return at < 0 ? line.length : at;
}

/** The lines of one text, coloured when they are asked for: opening a long file must not wait for its last line. */
export class Highlighter {
  private lang: Language;
  /** opens[i]: what is open before line i. */
  private opens: (Open | null)[] = [null];
  constructor(private lines: string[], name: string) {
    this.lang = languageOf(name);
  }
  tokens(index: number): Token[] {
    if (this.lang === PLAIN) return [{ kind: 'plain', text: this.lines[index] }];
    for (let i = this.opens.length - 1; i < index; i++) this.opens.push(tokenize(this.lines[i], this.lang, this.opens[i]).open);
    return tokenize(this.lines[index], this.lang, this.opens[index]).tokens;
  }
}
