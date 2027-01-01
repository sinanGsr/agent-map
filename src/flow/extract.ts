// One file in, plain facts out: which functions it has, what it imports, which URLs it calls, which
// routes it declares, which tables it touches, where it navigates. Nothing here looks at other files,
// so the result can be cached per file. link.ts turns the facts of all files into the graph.
import { anchored, callArgs, clean, identifiers, lineCounter, matchBracket, receiverStart, whole, wordStart, type Cleaned, type Lang } from './text';
import type { FlowOp } from '../shared/flow';
import { extractColumns, type ColumnFact } from './columns';
import { rtkEndpoints, type RtkEndpoint } from './rtkQuery';
import { extractWire, type WireFact } from './wire';

/** A function, method or top-level value. Links are traced unit by unit, not file by file: otherwise a
 *  screen using one function of a big api.ts would seem to call every endpoint in it. */
export interface Unit {
  name: string;
  /** Other names that lead here: the hooks RTK Query makes of an endpoint. */
  also?: string[];
  start: number;
  end: number;
  ids: string[];
  /** Classes it creates: `X(...)`, `new X`, `<X />`. Only then do the constructor and initState of X run. */
  makes: string[];
  /** Runs without being called by name (constructor, initState, build…). */
  auto: boolean;
}

/** A string in the code, or the name of a constant that holds one (resolved in link.ts). */
export interface Ref {
  text?: string;
  constant?: string;
}

export interface FileFacts {
  lang: Lang;
  /** Every identifier in the file. */
  ids: string[];
  imports: string[];
  /** Local name -> import specifier it came from (JS only). */
  bindings: Record<string, string>;
  /** Names from `import type`: they never touch data. */
  typeOnly: string[];
  reexports: string[];
  units: Unit[];
  classes: string[];
  supers: string[];
  constants: Record<string, string>;
  calls: { pos: number; line: number; method: string; url: Ref; callable?: boolean }[];
  routes: {
    pos: number;
    end: number;
    line: number;
    method: string;
    path: string;
    /** Identifiers of the handler argument, or the handler unit's name. */
    handler: string[];
    kind: 'http' | 'callable' | 'job';
    /** Collection that triggers the job. */
    trigger?: string;
    /** The router it is declared on. */
    on?: string;
    /** The part of `path` that the router itself adds. */
    own?: string;
  }[];
  /** `on.use(prefix, router)`. `ids`: names in the last argument, or a path to a file. Python: the parts of `users.router`. */
  mounts: { prefix: string; ids: string[]; on?: string; /** Flask: counts instead of the blueprint's own prefix. */ instead?: boolean }[];
  /** Python: local name -> what it stands for, `app.api.router`. */
  pyNames?: Record<string, string>;
  /** `export { handler as GET }`: a route handler of Next.js under another name. */
  verbs?: { method: string; name?: string }[];
  stores: { pos: number; line: number; name: Ref; op: FlowOp; engine: string; param?: { unit: string; index: number }; /** `name` is a Prisma model, whose table may be called something else. */ prisma?: boolean; /** Only if there is such a Prisma model: `db.user` may be anything. */ maybe?: boolean }[];
  /** `User.create()`, `db.insert(users)`: what is done to something that may be an ORM model. link.ts knows the models. */
  modelOps: { pos: number; line: number; name: string; op: FlowOp }[];
  /** Calls with a plain name as argument, `usePaged("trips")`: matched with helpers whose `stores` have a `param`. */
  named: { pos: number; line: number; callee: string; index: number; name: Ref }[];
  /** Tables declared here: migrations, ORM models. `model` is the class the code uses for it. */
  tables: { name: string; model?: string; engine: string; line: number }[];
  navs: { pos: number; line: number; target: Ref }[];
  /** Router entries: key -> component names seen in the entry. */
  navDefs: { key: Ref; components: string[]; path: boolean }[];
  /** The file is a route of its own: TanStack's createFileRoute('/books/$id'). */
  fileRoute?: string;
  /** JS: has a default export, as every page of a file-based router does. */
  hasDefault: boolean;
  /** JS: the default export is that of another file, `export { default } from '@/screens/Login'`. `name`: when it has one there. */
  defaultFrom?: { spec: string; name?: string };
  /** Widget / view classes that look like a whole screen (Dart, Kotlin, Swift). */
  screenClasses: { name: string; line: number }[];
  /** Visible UI pieces, and where the file uses other components: together they make the preview of a screen. */
  wire: WireFact[];
  uses: { name: string; pos: number }[];
  columns: ColumnFact[];
}

export const LANG_BY_EXT: Record<string, Lang> = {
  js: 'js', jsx: 'js', ts: 'js', tsx: 'js', mjs: 'js', cjs: 'js', vue: 'js', svelte: 'js',
  dart: 'dart', go: 'go', py: 'py', kt: 'jvm', java: 'jvm', swift: 'swift', php: 'php', sql: 'sql', prisma: 'prisma',
};

const KEYWORDS = new Set(
  'if for while switch catch return await new else do try function throw typeof super with when guard case assert in is as'.split(' '),
);
const AUTO = new Set(
  ('build initState onInit onReady didChangeDependencies createState constructor init __init__ viewDidLoad ' +
    'onCreate onViewCreated onCreateView componentDidMount setup mounted created body').split(' '),
);
const STR = `(?:'([^'\\n]*)'|"([^"\\n]*)"|\`([^\`]*)\`)`;
const CONST = `([A-Za-z_][\\w.]*)`;
/** A string literal or a (dotted) constant. Groups: 3 string forms, 1 constant. */
const ARG = `(?:[rf]?${STR}|${CONST})`;

/** `config.COL.members` -> "COL.members". The owner tells it apart from other things called "members". */
const qualified = (name: string | undefined) => name?.split('.').slice(-2).join('.');
const refOf = (m: RegExpExecArray, at: number): Ref => {
  const text = m[at] ?? m[at + 1] ?? m[at + 2];
  return text !== undefined ? { text } : { constant: qualified(m[at + 3]) };
};

function* matches(re: RegExp, s: string): Generator<RegExpExecArray> {
  re.lastIndex = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    yield m;
    if (m[0] === '') re.lastIndex++;
  }
}

export function extract(src: string, lang: Lang): FileFacts {
  const c = clean(src, lang);
  const line = lineCounter(src);
  const f: FileFacts = {
    // No prototype: `bindings.toString` must be empty unless the code has such a name.
    lang, ids: identifiers(c.mask), imports: [], bindings: Object.create(null), typeOnly: [], reexports: [], units: [], classes: [], supers: [], constants: Object.create(null), calls: [],
    routes: [], mounts: [], stores: [], modelOps: [], named: [], tables: [], navs: [], navDefs: [], hasDefault: false, screenClasses: [], wire: [], uses: [], columns: [],
  };
  f.columns = extractColumns(c, lang);
  if (lang === 'sql') {
    sqlTables(c.code, f, line);
    return f;
  }
  if (lang === 'prisma') {
    for (const m of matches(/^[^\S\n]*model\s+(\w+)\s*\{([^}]*)\}/gm, c.code)) {
      const mapped = /@@map\(\s*(?:name:\s*)?"([^"]+)"/.exec(m[2])?.[1];
      f.tables.push({ name: mapped ?? m[1], model: m[1], engine: 'Database', line: line(m.index + m[0].search(/\S/)) });
    }
    return f;
  }
  imports(c, f);
  units(c, f);
  const endpoints = lang === 'js' ? rtkEndpoints(c.code, c.mask) : [];
  if (endpoints.length) {
    // Each endpoint is a unit, and the createApi(…) around them is none: using one is not using all.
    f.units = f.units.filter((u) => !endpoints.some((e) => u.start < e.end && e.start < u.end));
    f.units.push(...endpoints.map((e): Unit => ({ name: e.name, also: e.hooks, start: e.start, end: e.end, ids: identifiers(c.mask.slice(e.start, e.end)), makes: [], auto: false })));
    f.units.sort((a, b) => a.start - b.start);
  }
  classes(c, f, line);
  // Dart: class R { static const login = '/login' }. JS: const COL = { members: 'members' }.
  const owners = [...matches(/^(?:export\s+)?(?:abstract\s+|final\s+)*(?:class|enum|object|const)\s+(\w+)[^{;\n]*\{/gm, c.mask)].map((m) => ({
    name: m[1], start: m.index, end: matchBracket(c.mask, m.index + m[0].length - 1),
  }));
  for (const m of matches(/\b([A-Za-z_]\w*)\s*(?::\s*(?:string|String)\s*)?[:=]\s*(?:'([^'\n]{1,160})'|"([^"\n]{1,160})")/g, c.code)) {
    const value = whole(c.code, c.mask, m[2] ?? m[3], m.index + m[0].length); // `url = '/boats/' + id` is not "/boats/"
    f.constants[m[1]] ??= value;
    const owner = owners.find((o) => o.start < m.index && m.index < o.end);
    if (owner) f.constants[`${owner.name}.${m[1]}`] ??= value;
  }
  // const API_URL = process.env.API_URL || 'https://…'
  for (const m of matches(/\b(\w+)\s*=\s*\(?\s*(?:process\.env|import\.meta\.env)[\w.]*\s*(?:\|\||\?\?)\s*['"](https?:[^'"\n]{1,160})['"]/g, c.code)) f.constants[m[1]] ??= m[2];
  routes(c, f, line);
  calls(c, f, line, endpoints);
  stores(c, f, line);
  modelOps(c, f, line);
  if (lang === 'js') repositories(c, f, line);
  tableParams(c, f, line);
  navigation(c, f, line);
  if (lang === 'js' || lang === 'dart' || lang === 'jvm' || lang === 'swift') {
    f.wire = extractWire(c, lang);
    f.uses = componentUses(c.mask, lang);
  }
  return f;
}

// ---------- structure ----------

// Line starts are written ^[^\S\n]* and not ^\s*: a long comment is a page of blank lines by now, and \s* would read
// all of them again from every line.

function imports(c: Cleaned, f: FileFacts): void {
  const add = (s: string) => f.imports.push(s);
  if (f.lang === 'js') {
    for (const m of matches(/\b(import|export)\s+(?:type\s+)?([\w$*\s{},]*?)\s*from\s*['"]([^'"\n]+)['"]/g, c.code)) {
      add(m[3]);
      if (m[1] === 'export') {
        f.reexports.push(m[3]);
        for (const name of boundNames(m[2])) f.bindings[name] ??= m[3];
      }
      else for (const name of boundNames(m[2])) f.bindings[name] = m[3];
      if (/^import\s+type\s/.test(m[0])) f.typeOnly.push(...boundNames(m[2]));
      else for (const t of m[2].matchAll(/\btype\s+\w+(?:\s+as\s+\w+)?/g)) f.typeOnly.push(...boundNames(t[0]));
    }
    for (const m of matches(/(?:\b(?:const|let|var)\s+([\w$\s{},:]+?)\s*=\s*(?:await\s+)?)?\b(?:require|import)\(\s*['"]([^'"\n]+)['"]/g, c.code)) {
      add(m[2]);
      if (m[1]) for (const name of boundNames(m[1])) f.bindings[name] = m[2];
    }
    const handlers = [...matches(/\bexport\s*\{([^}]*)\}(?!\s*from)/g, c.mask)].flatMap((m) => [...m[1].matchAll(/\b(\w+)\s+as\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map((x) => ({ method: x[2], name: x[1] })));
    // export const { GET, POST } = handlers
    const taken = [...matches(/\bexport\s+const\s*\{([^}]*)\}\s*=/g, c.mask)].flatMap((m) => boundNames(m[1])).filter((name) => /^(?:GET|POST|PUT|PATCH|DELETE)$/.test(name));
    if (handlers.length + taken.length) f.verbs = [...handlers, ...taken.map((method) => ({ method }))];
    // const Home = lazy(() => import('./Home'))
    for (const m of matches(/\b(?:const|let)\s+(\w+)\s*=\s*(?:\w+\.)?(?:lazy|dynamic|loadable)\w*\(\s*\(\)\s*=>\s*import\(\s*['"]([^'"\n]+)['"]/g, c.code)) {
      f.bindings[m[1]] = m[2];
    }
  } else if (f.lang === 'dart') {
    for (const m of matches(/^[^\S\n]*(import|export|part)\s+['"]([^'"\n]+)['"]/gm, c.code)) {
      add(m[2]);
      if (m[1] === 'export') f.reexports.push(m[2]);
    }
  } else if (f.lang === 'go') {
    for (const m of matches(/^[^\S\n]*(?:import\s+)?(?:[\w.]+\s+)?"([\w.\-/]+)"\s*$/gm, c.code)) add(m[1]);
  } else if (f.lang === 'py') {
    for (const m of matches(/^[^\S\n]*from\s+([\w.]+)\s+import\s+(\([^)]*\)|[^\n]+)/gm, c.code)) {
      add(m[1]);
      f.pyNames ??= Object.create(null) as Record<string, string>;
      for (const x of m[2].matchAll(/(\w+)(?:\s+as\s+(\w+))?/g)) f.pyNames[x[2] ?? x[1]] = m[1].endsWith('.') ? m[1] + x[1] : `${m[1]}.${x[1]}`;
      for (const name of m[2].match(/\w+/g) ?? []) add(m[1].endsWith('.') ? m[1] + name : `${m[1]}.${name}`);
    }
    for (const m of matches(/^[^\S\n]*import\s+([\w.]+)/gm, c.code)) add(m[1]);
  }
}

/** `A, { B, C as D, E: F }` -> A B D F */
function boundNames(s: string): string[] {
  return s
    .split(/[{},]/)
    .map((p) => p.trim().split(/\s+as\s+|\s*:\s*/).pop()!.replace(/^type\s+/, '').trim())
    .filter((p) => /^[\w$]+$/.test(p));
}

const makes = (mask: string) => [
  ...new Set([...matches(/<([A-Z]\w+)[\s/>]|\b([A-Z]\w+)\s*(?:<[\w\s,?<]{1,60}>+)?\(/g, mask)].map((m) => m[1] ?? m[2])),
];

/** `<LoginForm …>` in JSX, `LoginForm(…)` in Dart, Kotlin and Swift. */
function componentUses(mask: string, lang: Lang): FileFacts['uses'] {
  const re = lang === 'js' ? /<([A-Z]\w+)(?=[\s/>])/g : /\b([A-Z]\w+)\(/g;
  return [...matches(re, mask)].slice(0, 400).map((m) => ({ name: m[1], pos: m.index }));
}

function units(c: Cleaned, f: FileFacts): void {
  const seen = new Set<number>();
  const add = (name: string, start: number, bodyFrom = start) => {
    if (seen.has(start) || KEYWORDS.has(name)) return;
    seen.add(start);
    const end = f.lang === 'py' ? pythonEnd(c.mask, start) : statementEnd(c.mask, bodyFrom);
    f.units.push({ name, start, end, ids: identifiers(c.mask.slice(start, end)), makes: makes(c.mask.slice(start, end)), auto: AUTO.has(name) });
  };
  const byRegex = (re: RegExp) => {
    for (const m of matches(re, c.mask)) add(m[1], m.index);
  };
  /** `modifiers name(params) {`: check what follows the parameters to tell a definition from a call. */
  const methods = (indent: string, after: RegExp) => {
    const re = new RegExp(`^${indent}(?:[\\w<>?,.@\\[\\]]+[ \\t]+){0,6}(\\w+)(?:<[^>\\n(]*>)?\\(`, 'gm');
    for (const m of matches(re, c.mask)) {
      if (KEYWORDS.has(m[0].trim().split(/\s+/)[0]) || KEYWORDS.has(m[1])) continue;
      const close = matchBracket(c.mask, m.index + m[0].length - 1);
      const rest = after.exec(c.mask.slice(close, close + 160));
      if (rest) add(m[1], m.index, close + rest[0].length - 1);
    }
  };

  switch (f.lang) {
    case 'js':
      if (c.mask.includes('function')) byRegex(/^[ \t]{0,2}(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+(\w+)/gm);
      byRegex(/^(?:export\s+)?(?:const|let|var)\s+(\w+)/gm);
      byRegex(/^(?:module\.)?exports\.(\w+)\s*=/gm);
      byRegex(/^[ \t]{1,4}(\w+)\s*[:=]\s*(?:async\s*)?(?:\(|function|\w+\s*=>)/gm);
      methods('[ \\t]{1,4}', /^\s*(?::[^{;=\n]+)?\{/);
      break;
    case 'dart':
      methods('[ \\t]{0,2}', /^\s*(?:async\*?\s*|sync\*\s*)?(?:\{|=>)/);
      byRegex(/^[ \t]{0,2}(?:[\w<>?,.]+[ \t]+){0,5}get\s+(\w+)/gm);
      byRegex(/^[ \t]{0,2}(?:(?:static|final|late|const|var)\s+)+(?:[\w<>?,.]+[ \t]+){0,4}?(\w+)\s*=/gm);
      break;
    case 'go':
      byRegex(/^func\s+(?:\([^)]*\)\s*)?(\w+)/gm);
      byRegex(/^(?:var|const)\s+(\w+)/gm);
      break;
    case 'py':
      byRegex(/^[ \t]*(?:async\s+)?def\s+(\w+)/gm);
      // A class based view is one piece: the framework calls its methods, no code of the project does.
      byRegex(/^class\s+(\w+)\([^)\n]*(?:View|[vV]iew[sS]et|Resource)\w*[^)\n]*\)/gm);
      break;
    case 'jvm':
      byRegex(/^[ \t]*(?:[\w@]+\s+)*fun\s+(?:<[^>]*>\s*)?(?:\w+\.)?(\w+)/gm);
      methods('[ \\t]{1,4}', /^\s*(?:throws [\w, .]+)?\{/);
      break;
    case 'swift':
      byRegex(/^[ \t]*(?:[\w@]+\s+)*func\s+(\w+)/gm);
      byRegex(/^[ \t]*var\s+(body)\b/gm);
      break;
    case 'php':
      byRegex(/^[ \t]*(?:\w+\s+)*function\s+(\w+)/gm);
      break;
  }
  f.units.sort((a, b) => a.start - b.start || b.end - a.end);
  // `const api = { login: () => …, signup: () => … }` is a container: its members are the units, or
  // using api.login would count as using all of it. Anything nested in a function belongs to that
  // function: names like `mutationFn` or `onSuccess` say nothing outside of it.
  const kept: Unit[] = [];
  for (const [i, u] of f.units.entries()) {
    const container =
      /^\s*(?:export\s+)?(?:const|let|var)\s+\w+[^=\n]*=\s*(?:Object\.freeze\(\s*)?\{/.test(c.mask.slice(u.start, u.start + 300)) &&
      (f.units[i + 1]?.start ?? Infinity) < u.end;
    const outer = kept[kept.length - 1];
    if (!container && !(outer && u.start < outer.end)) kept.push(u);
  }
  f.units = kept;
}

/** End of a statement or definition in a brace language: the first line break outside all brackets. */
function statementEnd(mask: string, start: number): number {
  let depth = 0;
  for (let i = start; i < mask.length; i++) {
    const ch = mask[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (--depth < 0) return i;
    } else if (depth === 0 && (ch === ';' || (ch === ',' && /^[ \t]*\n/.test(mask.slice(i + 1, i + 40))))) return i; // "," ends an object member
    else if (depth === 0 && ch === '\n') {
      const next = /\S/.exec(mask.slice(i, i + 200))?.[0];
      const prev = mask.slice(Math.max(start, i - 60), i).trimEnd().slice(-1);
      // `=\n value`, `foo\n  .bar()`, `foo()\n{`: the statement goes on.
      if (!(next && '.?:{=&|+'.includes(next)) && !(prev && '=>(+&|:?'.includes(prev))) return i;
    }
  }
  return mask.length;
}

function pythonEnd(mask: string, start: number): number {
  const indent = /^[ \t]*/.exec(mask.slice(start))![0].length;
  const colon = matchBracket(mask, mask.indexOf('(', start));
  const re = /\n([ \t]*)(?=[^\s)\]}])/g;
  re.lastIndex = colon;
  for (let m = re.exec(mask); m; m = re.exec(mask)) if (m[1].length <= indent) return m.index;
  return mask.length;
}

function classes(c: Cleaned, f: FileFacts, line: (p: number) => number): void {
  if (f.lang === 'go') return;
  for (const m of matches(/\b(?:class|struct|interface|protocol|mixin|object)\s+(\w+)([^{;\n]*(?:\n[^{;\n]*){0,2})/g, c.mask)) {
    f.classes.push(m[1]);
    const supers = m[2].match(/[A-Z]\w+/g) ?? [];
    f.supers.push(...supers);
    const looksLikeScreen = /(Screen|Page|View|Activity|Fragment|ViewController)$/.test(m[1]);
    const isWidget =
      f.lang === 'dart'
        ? /extends\s+(?:\w*(?:Stateless|Stateful|Consumer|Hook)\w*|GetView|GetWidget|GetResponsiveView)\b/.test(m[2])
        : f.lang === 'swift'
          ? /:\s*.*\b(View|UIViewController|\w+ViewController)\b/.test(m[2])
          : f.lang === 'jvm' && /(Activity|Fragment)\b/.test(m[2]);
    if (looksLikeScreen && isWidget) f.screenClasses.push({ name: m[1], line: line(m.index) });
  }
  if (f.lang === 'jvm') {
    // Jetpack Compose: a screen is a function.
    for (const m of matches(/@Composable\s+(?:\w+\s+)*fun\s+(\w+Screen)\b/g, c.mask)) {
      f.screenClasses.push({ name: m[1], line: line(m.index) });
      f.classes.push(m[1]);
    }
  }
  if (f.lang !== 'py') for (const u of f.units) if (f.classes.includes(u.name)) u.auto = true; // constructors. Python: whole views
}

// ---------- backend routes ----------

const VERBS = 'get|post|put|patch|delete';
/** Names that say "router" by themselves, also when it was made in another file. */
const ROUTER_NAME = /(?:app|server|router|routes?|fastify|api)$/i;
/** `const r = express.Router()`: such a name says nothing, but the line that makes it does. */
const ROUTER_MADE = /\b(?:const|let|var)\s+(\w+)\s*(?::[^=;\n]+)?=\s*(?:new\s+)?(?:require\(\s*['"](?:express|fastify|hono|koa-router|@koa\/router|restify)['"]\s*\)|express|[fF]astify|Hono|(?:Koa)?Router|restify)(?:\.(?:Router|createServer))?\s*(?:<[^;\n()]*>)?\(/g;

function routes(c: Cleaned, f: FileFacts, line: (p: number) => number): void {
  const { code, mask } = c;
  const add = (pos: number, end: number, method: string, path: string, handler: string[], kind: 'http' | 'callable' | 'job' = 'http', trigger?: string) =>
    f.routes.push({ pos, end, line: line(pos), method: method.toUpperCase(), path, handler, kind, trigger });
  const on = (router: string, own = '') => Object.assign(f.routes[f.routes.length - 1], { on: router }, own ? { own } : {});
  /** Handler = the last argument. The ones before it are middleware, whose tables are not the route's. */
  const fromCall = (m: RegExpExecArray, method: string, path: string, kind: 'http' | 'callable' | 'job' = 'http', trigger?: string) => {
    const open = m.index + m[0].indexOf('(', m[0].search(/\(/));
    const args = callArgs(mask, open);
    const last = args[args.length - 1];
    const text = last ? mask.slice(last.start, last.end) : '';
    const bare = /^\s*(\w+)\s*$/.exec(text)?.[1]; // also a name too short for identifiers()
    add(m.index, matchBracket(mask, open), method, path, bare ? [bare] : identifiers(text), kind, trigger);
    return args.length;
  };
  const nextUnit = (pos: number) => f.units.find((u) => u.start >= pos || (u.start <= pos && u.end > pos && u.start > pos - 200));

  if (f.lang === 'js') {
    if (/\b(express|Router|fastify|Fastify|Hono|Koa|restify)\s*(?:\.Router\s*)?[(<]/.test(mask) || /['"](express|fastify|hono|koa|@koa\/router|restify)['"]/.test(code)) {
      const made = new Set([...matches(ROUTER_MADE, code)].map((m) => m[1]));
      const re = new RegExp(`\\b(\\w+)\\.(${VERBS}|all)(?:<[^()]{0,240}>)?\\(\\s*${STR}`, 'gi');
      for (const m of matches(re, code)) {
        if (!ROUTER_NAME.test(m[1]) && !made.has(m[1])) continue;
        const path = m[3] ?? m[4] ?? m[5];
        const open = m.index + m[0].indexOf('(');
        if (!path.startsWith('/') && path !== '*') continue;
        if (callArgs(mask, open).length < 2) continue; // app.get('port') reads a setting
        fromCall(m, m[2].toLowerCase() === 'all' ? 'ANY' : m[2], path);
        on(m[1]);
      }
      for (const m of matches(new RegExp(`\\.route\\(\\s*${STR}\\s*\\)`, 'g'), code)) {
        const path = m[1] ?? m[2] ?? m[3];
        const router = /(\w+)\s*$/.exec(mask.slice(Math.max(0, m.index - 60), m.index))?.[1];
        const chain = mask.slice(m.index + m[0].length, statementEnd(mask, m.index));
        for (const v of matches(new RegExp(`\\.(${VERBS})\\(`, 'g'), chain)) {
          const at = m.index + m[0].length + v.index;
          const open = at + v[0].length - 1;
          const last = callArgs(mask, open).pop();
          add(at, matchBracket(mask, open), v[1], path, last ? identifiers(mask.slice(last.start, last.end)) : []);
          if (router) on(router);
        }
      }
      for (const m of matches(new RegExp(`\\.(use|register|route)\\(\\s*(?:${STR}\\s*,)?`, 'g'), code)) {
        const open = m.index + m[0].indexOf('(');
        const args = callArgs(mask, open);
        // Fastify: app.register(boats, { prefix: '/boats' })
        const options = m[1] === 'register' && args.length > 1 ? /^\s*\{[\s\S]*?\bprefix\s*:\s*['"`]([^'"`\n]*)/.exec(code.slice(args[1].start, args[1].end))?.[1] : undefined;
        const last = options === undefined ? args.pop() : args[0];
        if (!last) continue;
        const prefix = m[2] ?? m[3] ?? m[4] ?? options;
        const text = code.slice(last.start, last.end);
        const inline = /require\(\s*['"]([^'"]+)/.exec(text)?.[1];
        if (prefix === undefined && !inline && !/^\s*\w+(?:\.\w+)?\s*$/.test(text)) continue; // app.use(cors())
        const router = /(\w+)\s*$/.exec(mask.slice(Math.max(0, m.index - 60), m.index))?.[1];
        f.mounts.push({ prefix: prefix ?? '', ids: inline ? [inline] : identifiers(mask.slice(last.start, last.end)), on: router });
      }
    }
    // NestJS
    const controllers = [...matches(new RegExp(`@Controller\\(\\s*(?:\\{[^}]*path:\\s*)?${STR}?`, 'g'), code)];
    if (controllers.length) {
      for (const m of matches(new RegExp(`@(Get|Post|Put|Patch|Delete|All)\\(\\s*${STR}?\\s*\\)`, 'g'), code)) {
        const u = f.units.find((x) => x.start > m.index);
        const base = controllers.filter((x) => x.index < m.index).pop(); // a file can hold several
        const prefix = base?.[1] ?? base?.[2] ?? base?.[3] ?? '';
        add(m.index, u?.end ?? m.index, m[1] === 'All' ? 'ANY' : m[1], `${prefix}/${m[2] ?? m[3] ?? m[4] ?? ''}`, u ? [u.name] : []);
      }
    }
    // Firebase functions: v1 (functions.https.onCall) and v2 (onCall)
    for (const m of matches(/(?:export\s+const\s+|exports\.)(\w+)\s*=\s*([\w.\s()'"{}:,/$-]{0,300}?)\b(onCall|onRequest|onSchedule|onRun|onDocument\w+|onValue\w+|onCreate|onUpdate|onDelete|onWrite|onMessagePublished|onObject\w+)\s*(?:<[^(]*>)?\(/g, code)) {
      const open = m.index + m[0].length - 1;
      const end = matchBracket(mask, open);
      const http = m[3] === 'onCall' || m[3] === 'onRequest';
      const trigger = http ? undefined : /['"`]\/?([\w-]+)\/\{/.exec(m[2] + code.slice(open, open + 300))?.[1];
      add(m.index, end, http ? 'POST' : m[3] === 'onSchedule' || m[3] === 'onRun' ? 'CRON' : 'ON', m[1], identifiers(mask.slice(open, end)), http ? 'callable' : 'job', trigger);
    }
    // node-cron
    for (const m of matches(/\bcron\.schedule\(\s*['"]([^'"]+)['"]/g, code)) fromCall(m, 'CRON', m[1], 'job');
  } else if (f.lang === 'go') {
    // chi: r.Route("/x", func(r chi.Router) { ... }) prefixes everything inside its range.
    const scopes = [...matches(/\.Route\(\s*"([^"]*)"\s*,\s*func/g, code)].map((m) => ({
      start: m.index, end: matchBracket(mask, m.index + 6), prefix: m[1],
    }));
    // gin, echo, fiber: v1 := r.Group("/v1")
    const groups: Record<string, string> = {};
    for (const m of matches(/\b(\w+)\s*:?=\s*(\w+)\.(?:Group|PathPrefix)\(\s*"([^"]*)"/g, code)) groups[m[1]] = (groups[m[2]] ?? '') + m[3];
    const prefix = (pos: number, recv: string) =>
      scopes.filter((s) => s.start < pos && pos < s.end).map((s) => s.prefix).join('') + (groups[recv] ?? '');
    for (const m of matches(/\b(\w+)\.(Get|Post|Put|Patch|Delete|GET|POST|PUT|PATCH|DELETE|HandleFunc|Handle|Any)\(\s*"([^"\n]*)"\s*,/g, code)) {
      if (!/^(?:[A-Z]+ )?\//.test(m[3]) && m[3] !== '') continue;
      const inline = /^([A-Z]+) (\/.*)$/.exec(m[3]); // net/http 1.22: "GET /x"
      const end = matchBracket(mask, m.index + m[0].indexOf('('));
      const chained = /^\s*\.Methods\(\s*(?:"([A-Z]+)"|http\.Method(\w+))/.exec(code.slice(end, end + 80)); // gorilla/mux
      const method = inline?.[1] ?? chained?.[1] ?? chained?.[2] ?? (/^(Handle|HandleFunc|Any)$/.test(m[2]) ? 'ANY' : m[2]);
      fromCall(m, method, prefix(m.index, m[1]) + (inline?.[2] ?? m[3]));
    }
  } else if (f.lang === 'py') {
    const prefixes: Record<string, string> = {};
    const argsAt = (open: number) => callArgs(mask, open).map((a) => code.slice(a.start, a.end).trim());
    const prefixIn = (args: string[]) => args.map((a) => /^(?:url_)?prefix\s*=\s*['"]([^'"]*)/.exec(a)?.[1]).find((p) => p !== undefined);
    for (const m of matches(/\b(\w+)\s*=\s*(?:APIRouter|Blueprint)\(/g, mask)) prefixes[m[1]] = prefixIn(argsAt(m.index + m[0].length - 1)) ?? '';
    for (const m of matches(/@(\w+)\.(get|post|put|patch|delete|route|websocket)\(\s*['"]([^'"\n]*)['"]/g, code)) {
      const end = matchBracket(mask, m.index + m[0].indexOf('('));
      const u = nextUnit(end);
      const methods = /\bmethods\s*=\s*[[({]([^\])}]*)/.exec(code.slice(m.index, end))?.[1].match(/\w+/g) ?? ['GET'];
      const own = Object.hasOwn(prefixes, m[1]) ? prefixes[m[1]] : '';
      add(m.index, u?.end ?? m.index, m[2] === 'websocket' || (m[2] === 'route' && methods.length > 1) ? 'ANY' : m[2] === 'route' ? methods[0] : m[2], own + m[3], u ? [u.name] : []);
      on(m[1], own);
    }
    for (const m of matches(/\b(\w+)\.(include_router|register_blueprint)\(/g, mask)) {
      const args = argsAt(m.index + m[0].length - 1);
      if (!/^\w+(?:\.\w+)*$/.test(args[0] ?? '')) continue;
      const prefix = prefixIn(args);
      f.mounts.push({ prefix: prefix ?? '', ids: args[0].split('.'), on: m[1], ...(prefix && m[2] === 'register_blueprint' ? { instead: true } : {}) });
    }
    if (/\burlpatterns\b/.test(code)) {
      for (const m of matches(/\b(?:re_)?path\(\s*r?['"]([^'"\n]*)['"]\s*,\s*([\w.]+)/g, code)) {
        const path = m[1].replace(/\(\?P(<\w+>)(?:[^()]|\([^()]*\))*\)/g, '$1').replace(/[\^$]/g, '');
        if (m[2] !== 'include') {
          add(m.index, m.index, 'ANY', '/' + path, m[2].split('.'));
          continue;
        }
        const what = /^\(\s*\(?\s*(?:['"]([\w.]+)['"]|(\w+)\.urls\b)/.exec(code.slice(m.index + m[0].length, m.index + m[0].length + 200));
        if (what) f.mounts.push({ prefix: path, ids: (what[1] ?? what[2]).split('.') });
      }
      // Django REST framework: router.register('books', BookViewSet) is a list and its items.
      if (/Router\(/.test(mask)) {
        for (const m of matches(/\b(\w+)\.register\(\s*r?['"]([^'"\n]*)['"]\s*,\s*([\w.]+)/g, code)) {
          for (const item of ['', '/<pk>']) {
            add(m.index, m.index, 'ANY', `/${m[2]}${item}`, m[3].split('.'));
            on(m[1]);
          }
        }
      }
    }
  } else if (f.lang === 'jvm') {
    const classAt = code.search(/\b(?:class|interface)\s+\w+/);
    const base = /@RequestMapping\(\s*(?:(?:value|path)\s*=\s*)?"([^"]*)"/.exec(code.slice(0, Math.max(0, classAt)))?.[1] ?? '';
    for (const m of matches(/@(Get|Post|Put|Patch|Delete)Mapping(?:\(\s*(?:(?:value|path)\s*=\s*)?(?:"([^"]*)")?)?/g, code)) {
      const u = f.units.find((x) => x.start > m.index);
      add(m.index, u?.end ?? m.index, m[1], `${base}/${m[2] ?? ''}`, u ? [u.name] : []);
    }
  } else if (f.lang === 'php') {
    for (const m of matches(/\bRoute::(get|post|put|patch|delete|any)\(\s*['"]([^'"\n]*)['"]/g, code)) {
      const open = m.index + m[0].indexOf('(');
      const action = code.slice(open, matchBracket(mask, open));
      const ids = [...(/(\w+)::class/.exec(action)?.slice(1) ?? []), ...(/['"@](\w+)['"]\s*\]?\s*\)$/.exec(action)?.slice(1) ?? [])];
      add(m.index, matchBracket(mask, open), m[1] === 'any' ? 'ANY' : m[1], '/' + m[2].replace(/^\//, ''), ids);
    }
  }
}

// ---------- frontend calls ----------

const NOT_HTTP = /(params|headers|cookies?|storage|cache|map|set|formdata|prefs|preferences|registry|config)$/i;
const looksLikeUrl = (s: string) => /^(https?:\/\/|\/|\$|\\\()/.test(s) && s.length > 1;

// `base + '/path'`: skip the base. The path is what matters.
const PLUS = `(?:[\\w.!?]+\\s*\\+\\s*)?`;
const URI = `(?:Uri\\.parse\\(\\s*|Uri\\.https?\\([^,)]*,\\s*|URL\\(string:\\s*|new URL\\(\\s*)?`;
const METHOD_CALL = new RegExp(`([\\w)\\]]+)[!?]?\\s*\\.\\s*(${VERBS}|getUri|postUri)(?:<[^()]{0,240}>)?\\(\\s*${URI}${PLUS}${ARG}`, 'y');
const METHOD_ANCHOR = new RegExp(`\\.\\s*(?:${VERBS}|getUri|postUri)[(<]`, 'g');
const FETCH_CALL = new RegExp(`(?<![<\\w])(\\w*(?:fetch|request|axios|api|http)\\w*)(?:<[^()]{0,240}>)?\\(\\s*${URI}${PLUS}(?:${STR}|((?:[A-Z]\\w*\\.)+\\w+))`, 'iy');
const FETCH_ANCHOR = /fetch|request|axios|api|http/gi;

function calls(c: Cleaned, f: FileFacts, line: (p: number) => number, endpoints: RtkEndpoint[]): void {
  const { code, mask } = c;
  const inRoute = (pos: number) => f.routes.some((r) => r.pos <= pos && pos < r.pos + 12);
  const seen = new Set<number>();
  const add = (pos: number, method: string, url: Ref, callable = false) => {
    if (mask[pos] === ' ' || seen.has(pos) || inRoute(pos)) return; // blank in the mask: inside a string
    seen.add(pos);
    f.calls.push({ pos, line: line(pos), method, url, callable });
  };
  for (const e of endpoints) for (const { pos, method, url } of e.calls) f.calls.push({ pos, line: line(pos), method, url: { text: url } });
  if (f.lang !== 'go' && f.lang !== 'php') {
    // api.get('/x'), http.post(Uri.parse('$base/x')), dio.get(Endpoints.login)
    for (const m of anchored(METHOD_CALL, METHOD_ANCHOR, receiverStart, code)) {
      if (NOT_HTTP.test(m[1])) continue;
      const url = refOf(m, 3);
      if (url.text !== undefined) url.text = whole(code, mask, url.text, m.index + m[0].length);
      const known = /(api|axios|http|client|dio|request|fetch|service|instance)\w*$/i.test(m[1]);
      // api.get('boats'): only for what can be nothing but an HTTP client, and not for Express, where it reads a setting.
      const plain = !f.routes.length && /^(?:\w*api|axios|dio|ky|\w*(?:api|axios|dio)(?:client|instance))$/i.test(m[1]) && /^[a-z][\w-]*$/.test(url.text ?? '') && /^\s*[,)]/.test(code.slice(m.index + m[0].length, m.index + m[0].length + 80));
      if (url.text !== undefined ? !looksLikeUrl(url.text) && !plain && !(known && /^[\w-]+\/[\w$]/.test(url.text)) : !known) continue;
      add(m.index, m[2].replace('Uri', '').toUpperCase(), url);
    }
    // fetch(`${base}/x`, { method: 'POST' }), apiFetch<T>('/x'), axios({...})
    for (const m of anchored(FETCH_CALL, FETCH_ANCHOR, wordStart, code)) {
      let text = m[2] ?? m[3] ?? m[4];
      if (text !== undefined) text = whole(code, mask, text, m.index + m[0].length);
      if (text !== undefined && !looksLikeUrl(text)) continue;
      const open = m.index + m[0].indexOf('(');
      const rest = code.slice(open, matchBracket(mask, open));
      const method = /\bmethod\s*:\s*['"](\w+)['"]/.exec(rest)?.[1] ?? /,\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/.exec(rest)?.[1];
      // apiPost('/x'), or the verb as an argument, or plain fetch, which defaults to GET.
      const verb = /(get|post|put|patch|delete)/i.exec(m[1].replace(/fetch|request|axios|api|http/gi, ' '))?.[1];
      add(m.index, (method ?? verb)?.toUpperCase() ?? (m[1] === 'fetch' ? 'GET' : 'ANY'), text !== undefined ? { text } : { constant: qualified(m[5]) });
    }
    for (const m of matches(/\baxios(?:\.request)?\(\s*\{/g, code)) {
      const open = m.index + m[0].length - 1;
      const body = code.slice(open, matchBracket(mask, open));
      const url = new RegExp(`\\burl\\s*:\\s*${PLUS}${ARG}`).exec(body);
      if (!url) continue;
      const ref = refOf(url, 1);
      if (ref.text !== undefined) ref.text = whole(code, mask, ref.text, open + url.index + url[0].length);
      add(m.index, /\bmethod\s*:\s*['"](\w+)/.exec(body)?.[1].toUpperCase() ?? 'GET', ref);
    }
    // The project's own helpers: download(`/api/statement?…`), post('/v1/x'). The path gives them away.
    const hasApiPath = /\/(api|v\d)\/\w/.test(code);
    for (const m of hasApiPath ? matches(/\b\w+(?:<[^()]{0,240}>)?\(\s*(?:'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`)/g, code) : []) {
      const text = whole(code, mask, m[1] ?? m[2] ?? m[3], m.index + m[0].length);
      if (!/^(?:\$\{[^}]*\}|\$\w+)?\/(api|v\d)\/\w/.test(text) || f.calls.some((x) => x.pos <= m.index && m.index < x.pos + 200 && x.url.text === text)) continue;
      if (/^(use|route|register|path|include|startsWith|includes|test|match)\b/.test(m[0])) continue;
      const verb = /^\w*?(get|post|put|patch|delete)/i.exec(m[0])?.[1];
      add(m.index, verb?.toUpperCase() ?? 'ANY', { text });
    }
    // Dart: http.MultipartRequest('POST', Uri.parse('$base/upload'))
    for (const m of f.lang === 'dart' ? matches(new RegExp(`\\b(?:Multipart|Streamed)?Request\\(\\s*['"](GET|POST|PUT|PATCH|DELETE)['"]\\s*,\\s*${URI}${PLUS}${STR}`, 'g'), code) : []) {
      add(m.index, m[1], { text: whole(code, mask, m[2] ?? m[3] ?? m[4], m.index + m[0].length) });
    }
    // Retrofit
    if (f.lang === 'jvm' || f.lang === 'dart') {
      for (const m of matches(/@(GET|POST|PUT|PATCH|DELETE)\(\s*['"]([^'"\n]+)['"]/g, code)) add(m.index, m[1], { text: '/' + m[2].replace(/^\//, '') });
    }
    for (const m of matches(new RegExp(`\\bhttpsCallable(?:<[^()]*>)?\\(\\s*(?:\\w+\\s*,\\s*)?${ARG}`, 'g'), code)) add(m.index, 'POST', refOf(m, 1), true);
  }
}

// ---------- database ----------

const WRITE = /\.(set|add|update|delete|push|remove|insert|upsert|create|createMany|updateMany|deleteMany|save|destroy|insertOne|insertMany|updateOne|deleteOne|findOneAndUpdate|findByIdAndUpdate|findByIdAndDelete|setData|addDocument|updateChildren|setValue|removeValue)\s*\(|\b(setDoc|addDoc|updateDoc|deleteDoc)\s*\(/;
const READ = /\.(get|snapshots|onSnapshot|on|once|onValue|where|stream|find\w*|select|count|aggregate|valueChanges|getDocuments|addSnapshotListener|observe|limit|orderBy)\s*\(|\b(getDocs?|onSnapshot|query|onValue)\s*\(/;

const opOf = (s: string): FlowOp | undefined => {
  const w = WRITE.test(s);
  const r = READ.test(s);
  return w && r ? 'both' : w ? 'write' : r ? 'read' : undefined;
};

function stores(c: Cleaned, f: FileFacts, line: (p: number) => number): void {
  const { code, mask } = c;
  const add = (pos: number, name: Ref, engine: string, op?: FlowOp) => {
    if (name.text !== undefined) {
      name.text = name.text.replace(/^\//, '').split('/')[0];
      if (!/^[\w.-]+$/.test(name.text)) return; // starts with an interpolation: unknown
    } else if (!name.constant) return;
    f.stores.push({ pos, line: line(pos), name, engine, op: op ?? around(pos) });
  };
  /** Read or write? Look at the rest of the statement, or, for `const x = db.ref('y')`, at all uses of x. */
  const around = (pos: number): FlowOp => {
    const end = Math.min(statementEnd(mask, pos), pos + 500);
    const before = code.slice(Math.max(0, pos - 80), pos);
    const direct = opOf(code.slice(pos, end).replace(/^[^)]*\)/, '')) ?? opOf(before.slice(Math.max(0, before.lastIndexOf(';'))).split('\n').slice(-2).join('\n'));
    if (direct) return direct;
    const name = /(\w+)\s*(?:=>|=)\s*[\w.()]*$/.exec(before)?.[1] ?? /get\s+(\w+)\s*=>\s*[\w.()\s]*$/.exec(before)?.[1];
    if (name && name.length > 1) {
      const uses = [...matches(new RegExp(`\\b${name}\\b[^;\\n]*(?:\\n\\s*\\.[^;\\n]*)*`, 'g'), code)].map((m) => m[0]).join('\n');
      return opOf(uses) ?? 'read';
    }
    return 'read';
  };

  if (/firestore|firebase/i.test(code)) {
    for (const m of matches(new RegExp(`\\b(?:collection|collectionGroup)(?:<[^()]*>)?\\(\\s*(?:(?!['"\`])[\\w.()]+\\s*,\\s*)?${ARG}\\s*[,)]`, 'g'), code)) add(m.index, refOf(m, 1), 'Firestore');
    for (const m of matches(new RegExp(`(?<!\\.)\\bdoc\\(\\s*\\w+\\s*,\\s*${ARG}`, 'g'), code)) add(m.index, refOf(m, 1), 'Firestore');
  } else if (/\.collection\(/.test(code)) {
    for (const m of matches(new RegExp(`\\.collection(?:<[^()]*>)?\\(\\s*${ARG}\\s*[,)]`, 'g'), code)) add(m.index, refOf(m, 1), /mongo/i.test(code) ? 'MongoDB' : 'Firestore');
  }
  if (/firebase\/database|firebase_database|admin\.database\(|getDatabase|\bdatabase\(\)|FirebaseDatabase|\bdb\.ref\(/.test(code)) {
    for (const m of matches(new RegExp(`(\\.)?\\b(?:ref|refFromURL|dbRef|databaseRef)\\(\\s*(?:(\\w+)\\s*,\\s*)?${STR}`, 'g'), code)) {
      if (!m[1] && !m[2]) continue; // Vue's ref('') has neither a receiver nor a database argument
      if (/storage|bucket/i.test((m[2] ?? '') + code.slice(Math.max(0, m.index - 30), m.index))) continue;
      add(m.index, { text: m[3] ?? m[4] ?? m[5] }, 'Realtime DB');
    }
  }
  if (/supabase/i.test(code)) {
    for (const m of matches(new RegExp(`\\.from\\(\\s*${STR}\\s*\\)`, 'g'), code)) {
      // supabase.storage.from('avatars') is a bucket, Buffer.from('abc') just bytes.
      if (!/(?:\bstorage|\bBuffer|Array)\s*$/.test(code.slice(Math.max(0, m.index - 30), m.index))) add(m.index, { text: m[1] ?? m[2] ?? m[3] }, 'Supabase');
    }
  }
  for (const m of matches(/\bprisma\w*\.(\w+)\.(\w+)\(/g, mask)) {
    if (m[1].startsWith('$')) continue;
    add(m.index, { text: m[1][0].toUpperCase() + m[1].slice(1) }, 'Database', WRITE.test(`.${m[2]}(`) ? 'write' : 'read');
    f.stores[f.stores.length - 1].prisma = true;
  }
  // `export const db = new PrismaClient()`, and the `tx` of a transaction.
  for (const m of f.lang === 'js' ? matches(/\b(?:db|tx)\.([a-z]\w*)\.(findMany|findUnique|findFirst|findUniqueOrThrow|findFirstOrThrow|create|createMany|update|updateMany|upsert|delete|deleteMany|count|aggregate|groupBy)\(/g, mask) : []) {
    add(m.index, { text: m[1][0].toUpperCase() + m[1].slice(1) }, 'Database', WRITE.test(`.${m[2]}(`) ? 'write' : 'read');
    Object.assign(f.stores[f.stores.length - 1], { prisma: true, maybe: true });
  }

  // ORM models. Uses of the model class are found in link.ts, once all models are known.
  const model = (re: RegExp, engine: string, name = 1, cls = 1) => {
    for (const m of matches(re, code)) f.tables.push({ name: m[name], model: m[cls], engine, line: line(m.index) });
  };
  model(/\bmongoose\.model(?:<[^(]*>)?\(\s*['"](\w+)['"]/g, 'MongoDB');
  if (/mongoose/.test(code)) model(/(?<!mongoose\.)\bmodel(?:<[^(]*>)?\(\s*['"](\w+)['"]/g, 'MongoDB');
  model(/\bsequelize\.define\(\s*['"](\w+)['"]/g, 'Database');
  model(/@Entity\(\s*(?:name\s*=\s*)?\{?\s*(?:name:\s*)?['"](\w+)['"][^)]*\)[\s\S]{0,200}?\bclass\s+(\w+)/g, 'Database', 1, 2);
  // Without a name, the table is called after the class.
  if (f.lang === 'js') model(/@Entity\(\s*\)[\s\S]{0,200}?\bclass\s+(\w+)/g, 'Database');
  if (/@nestjs\/mongoose/.test(code)) model(/@Schema\([^)]*\)[\s\S]{0,200}?\bclass\s+(\w+)/g, 'MongoDB');
  model(/\b(?:const|let)\s+(\w+)\s*=\s*(?:pg|mysql|sqlite)Table\(\s*['"](\w+)['"]/g, 'Database', 2, 1);
  model(/^class\s+(\w+)\([^)]*\bmodels\.Model\b/gm, 'Database');
  const named = [...matches(/__tablename__\s*=\s*['"](\w+)['"]/g, code)];
  const owners = named.length ? [...matches(/^class\s+(\w+)/gm, code)] : [];
  for (const m of named) {
    const cls = owners.filter((o) => o.index + o[0].length <= m.index).pop()?.[1];
    f.tables.push({ name: m[1], model: cls, engine: 'Database', line: line(m.index) });
  }
  if (f.lang === 'php') model(/\bclass\s+(\w+)\s+extends\s+Model\b/g, 'Database');

  // Queries are often glued together from several strings, so WITH names count for the whole file.
  const ctes = cteNames(c.strings.map((s) => s.text).join('\n'));
  for (const s of c.strings) if (s.text.length > 12) for (const q of sqlUses(s.text, ctes)) add(s.pos + q.pos, { text: q.name }, 'SQL', q.op);
}

const MODEL_WRITE = /(?:\.|::|->)\s*(?:create|insert|update|delete|destroy|save|upsert|remove|replace|truncate|bulk|increment|decrement|restore|forceDelete|findOneAnd|findByIdAnd|findOrCreate|firstOrCreate|get_or_create)\w*\s*\(/;
const MODEL_READ = /(?:\.|::|->)\s*(?:find(?!OneAnd|ByIdAnd|OrCreate)|get|all|filter|first|last|count|where|with|select|exists|exclude|aggregate|distinct|order|paginate|latest|scalar|one|values|annotate)\w*\s*\(/;

/** Read or write, for things that may be ORM models. Which names are models is only known in link.ts. */
function modelOps(c: Cleaned, f: FileFacts, line: (p: number) => number): void {
  const { mask } = c;
  if (!/^(?:js|py|php|jvm)$/.test(f.lang)) return; // no ORM is read in the other languages
  const add = (pos: number, name: string, op: FlowOp | undefined) => {
    if (op) f.modelOps.push({ pos, line: line(pos), name, op });
  };
  const opIn = (chain: string): FlowOp | undefined => {
    const w = MODEL_WRITE.test(chain);
    const r = MODEL_READ.test(chain);
    return w ? 'write' : r ? 'read' : undefined; // User.where(…).update(…) finds the rows to write them
  };
  // User.find(), Book.objects.filter().delete(), Book::create()
  for (const m of matches(/\b([A-Z]\w+)\s*(?=\.|::)/g, mask)) add(m.index, m[1], opIn(chainAt(mask, m.index)));
  // db.insert(users), session.query(Book).delete(), db.add(Book()), select(Book)
  for (const m of matches(/\b(insert|into|update|delete|add|persist|merge|remove|from|query|select|get|\w*[jJ]oin)\(\s*(?:new\s+)?(?:\w+\.)?([A-Za-z_]\w*)\s*(?=[,()])/g, mask)) {
    const writes = /^(insert|into|update|delete|add|persist|merge|remove)$/.test(m[1]);
    add(m.index, m[2], writes ? 'write' : opIn(chainAt(mask, m.index)) ?? 'read');
  }
  // const u = new User(…); await u.save()
  if (!/\.(?:save|add|add_all|persist|bulk_create)\(/.test(mask)) return;
  for (const m of matches(/\b([A-Z]\w+)\(/g, mask)) {
    const u = f.units.find((x) => x.start <= m.index && m.index < x.end) ?? f.routes.find((r) => r.pos <= m.index && m.index < r.end && r.end !== Infinity);
    if (!u) continue;
    if (/\.(?:save|add|add_all|persist|bulk_create)\(/.test(mask.slice(m.index, u.end))) add(m.index, m[1], 'write');
  }
}

/** `constructor(private repo: Repository<User>)`, then `this.repo.find()`: the model is only named at the top of the class. */
function repositories(c: Cleaned, f: FileFacts, line: (p: number) => number): void {
  const { mask } = c;
  const models = new Map([...matches(/\b(\w+)[?!]?:\s*(?:\w+\.)?(?:Repository|Model)<\s*(\w+?)(?:Document)?\s*>/g, mask)].map((m) => [m[1], m[2]]));
  if (!models.size) return;
  for (const m of matches(/\bthis\s*\.\s*(\w+)(?=\s*\.)/g, mask)) {
    const name = models.get(m[1]);
    const unit = name && f.units.find((u) => u.start <= m.index && m.index < u.end);
    if (!unit) continue;
    const chain = chainAt(mask, m.index);
    const op: FlowOp | undefined = MODEL_WRITE.test(chain) ? 'write' : MODEL_READ.test(chain) ? 'read' : undefined;
    if (op) f.modelOps.push({ pos: m.index, line: line(m.index), name, op });
    if (!unit.ids.includes(name)) unit.ids.push(name);
  }
}

/** `User.find().sort()` without what is inside the brackets: a callback in there has a story of its own. */
function chainAt(mask: string, start: number): string {
  let out = '';
  for (let i = start; i < mask.length && out.length < 200; i++) {
    const ch = mask[i];
    if (ch === '(' || ch === '[') {
      out += '(';
      i = matchBracket(mask, i) - 1;
    } else if (/\s/.test(ch)) {
      // A chain goes on over a line break only with a dot or an arrow.
      const next = /\S/.exec(mask.slice(i, i + 200));
      if (!next || !/^(?:\.|->|::|\?\.)/.test(mask.slice(i + next.index, i + next.index + 2))) break;
      i += next.index - 1;
    } else if (/[\w.:?!>-]/.test(ch)) out += ch;
    else break;
  }
  return out;
}

const NAME_ARG = /^\s*(?:\w+:\s*)?(?:['"`]([\w-]{2,60})['"`]|([A-Z]\w*\.\w+))\s*$/;

/** `function usePaged(table) { … collection(db, table) }`: which table it is, only the caller knows. */
function tableParams(c: Cleaned, f: FileFacts, line: (p: number) => number): void {
  const typeFirst = f.lang === 'dart' || f.lang === 'jvm' || f.lang === 'php';
  for (const s of f.stores) {
    if (!s.name.constant || s.name.constant.includes('.')) continue;
    const unit = f.units.find((u) => u.start <= s.pos && s.pos < u.end);
    const open = unit ? c.mask.indexOf('(', c.mask.indexOf(unit.name, unit.start)) : -1;
    if (!unit || open < 0 || open > s.pos) continue;
    const params = callArgs(c.mask, open).map((a) => {
      const names = c.mask.slice(a.start, a.end).split('=')[0].match(/\w+/g) ?? [];
      return typeFirst ? names[names.length - 1] : names[0];
    });
    const index = params.indexOf(s.name.constant);
    if (index >= 0) s.param = { unit: unit.name, index };
  }
  for (const m of matches(/\b([A-Za-z_]\w{2,})\s*(?:<[^()\n]{0,120}>)?\(/g, c.mask)) {
    if (KEYWORDS.has(m[1]) || f.named.length > 3000) continue;
    const open = m.index + m[0].length - 1;
    // Cheap look first: most calls have no string or CONSTANT near the start.
    if (!/['"`]|\b[A-Z]\w*\.\w/.test(c.code.slice(open, open + 160))) continue;
    callArgs(c.mask, open).slice(0, 4).forEach((a, index) => {
      const arg = NAME_ARG.exec(c.code.slice(a.start, a.end));
      if (arg) f.named.push({ pos: m.index, line: line(m.index), callee: m[1], index, name: arg[1] ? { text: arg[1] } : { constant: arg[2] } });
    });
  }
}

const SQL_WORDS = new Set('select set where the a an your this that unnest lateral only values information_schema generate_series jsonb_array_elements json_each each now all dual'.split(' '));

/** Tables named in an SQL string. Keywords must be uppercase: "select from the list" is English. */
export function sqlUses(sql: string, ctes: ReadonlySet<string> = cteNames(sql)): { name: string; op: FlowOp; pos: number }[] {
  if (!/\b(SELECT\b[\s\S]*\bFROM|INSERT INTO|DELETE FROM|JOIN)\b|\bUPDATE\s+\S+\s+(?:\w+\s+)?SET\b/.test(sql)) return [];
  const text = sql.replace(/--[^\n]*/g, (x) => ' '.repeat(x.length));
  const out = new Map<string, { name: string; op: FlowOp; pos: number }>();
  for (const m of matches(/\b(FROM|JOIN|INSERT INTO|UPDATE|DELETE FROM)\s+(?:ONLY\s+)?(?:["`]?\w+["`]?\.)?["`]?([A-Za-z_]\w+)\b["`]?(?!\s*\()/g, m0(text))) {
    const name = m[2];
    if (ctes.has(name.toLowerCase()) || SQL_WORDS.has(name.toLowerCase())) continue;
    if (/\bEXTRACT\s*\([^)]*$/i.test(text.slice(Math.max(0, m.index - 40), m.index))) continue; // EXTRACT(x FROM col)
    const op: FlowOp = /^(FROM|JOIN)$/.test(m[1]) ? 'read' : 'write';
    const prev = out.get(name);
    if (!prev) out.set(name, { name, op, pos: m.index });
    else if (prev.op !== op) prev.op = 'both';
  }
  return [...out.values()];
}
/** Names defined by WITH: temporary results, not tables. */
function cteNames(sql: string): Set<string> {
  return new Set([...matches(/\b(\w+)\s+AS\s+(?:NOT\s+MATERIALIZED\s+|MATERIALIZED\s+)?\(/gi, sql)].map((m) => m[1].toLowerCase()));
}
/** "INSERT INTO x (" has a parenthesis after the name that is not a function call: hide it. */
const m0 = (s: string) => s.replace(/(INSERT INTO\s+[\w."`]+\s*)\(/g, '$1 ');

function sqlTables(code: string, f: FileFacts, line: (p: number) => number): void {
  for (const m of matches(/\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:["`]?\w+["`]?\.)?["`]?(\w+)/gi, code)) {
    f.tables.push({ name: m[1], engine: 'SQL', line: line(m.index) });
  }
}

// ---------- navigation ----------

/** `<Route … />`, and not `<Route …>` with others in it. */
function closesItself(mask: string, tag: number): boolean {
  for (let i = tag; i < Math.min(mask.length, tag + 4000); i++) {
    if (mask[i] === '{') i = matchBracket(mask, i) - 1;
    else if (mask[i] === '>') return mask[i - 1] === '/';
  }
  return true;
}

/** A page that is only a door: `export { default } from './Login'`, or the import and `export default Login`. */
function defaultFrom(c: Cleaned, f: FileFacts): FileFacts['defaultFrom'] {
  const again = /\bexport\s*\{([^}]*)\}\s*from\s*['"]([^'"\n]+)['"]/g;
  for (const m of matches(again, c.code)) {
    const name = /(?:\b(\w+)\s+as\s+)?\bdefault\s*(?:,|$)/.exec(m[1].trim());
    if (name) return { spec: m[2], name: name[1] === 'default' ? undefined : name[1] };
  }
  const name = /\bexport\s+default\s+(\w+)\s*;?\s*$/m.exec(c.mask)?.[1];
  const spec = name && Object.hasOwn(f.bindings, name) ? f.bindings[name] : undefined;
  return spec ? { spec, name } : undefined;
}

/** The path of a route inside of another one: "users" in "/admin" is "/admin/users". */
function inside(parent: string | undefined, path: string): string {
  if (!path) return parent ?? '';
  return path.startsWith('/') || !parent ? path : `${parent.replace(/\/?\*?$/, '')}/${path}`;
}

/** Router entries as objects with `children`: position of `path:` or `index:` -> the whole path. */
function nestedPaths({ code, mask }: Cleaned): Map<number, string> {
  const out = new Map<number, string>();
  if (!/\bchildren\s*:/.test(mask)) return out;
  const hits = [...matches(new RegExp(`\\bpath:\\s*${STR}|\\bindex:\\s*true\\b`, 'g'), code)];
  /** Per open bracket, the path of the routes in it. */
  const open: (string | undefined)[] = [];
  let at = 0;
  for (const m of hits) {
    for (; at < m.index; at++) {
      const ch = mask[at];
      if (ch === '{' || ch === '[' || ch === '(') open.push(open[open.length - 1]);
      else if (ch === '}' || ch === ']' || ch === ')') open.pop();
    }
    const path = inside(open[open.length - 1], m[1] ?? m[2] ?? m[3] ?? '') || '/';
    out.set(m.index, path);
    if (open.length) open[open.length - 1] = path;
  }
  return out;
}

function navigation(c: Cleaned, f: FileFacts, line: (p: number) => number): void {
  const { code, mask } = c;
  /** Like refOf for a match that ends with the address. */
  const address = (m: RegExpExecArray, at: number): Ref => {
    const ref = refOf(m, at);
    return ref.text === undefined ? ref : { text: whole(code, mask, ref.text, m.index + m[0].length) };
  };
  const nav = (pos: number, target: Ref) => {
    if (target.text !== undefined || target.constant) f.navs.push({ pos, line: line(pos), target });
  };
  const def = (key: Ref, body: string, path: boolean) => {
    const components = (body.match(/\b[A-Z]\w+/g) ?? []).filter((x) => !f.constants[x]);
    f.navDefs.push({ key, components, path });
  };

  if (f.lang === 'js') {
    f.hasDefault = /\bexport\s+(?:default\b|\{[^}]*\bdefault\s*[,}])/.test(mask);
    f.defaultFrom = defaultFrom(c, f);
    const own = /\bcreate(?:Lazy)?FileRoute\(\s*['"]([^'"\n]*)['"]/.exec(code);
    if (own && /\bcomponent\s*:/.test(mask)) f.fileRoute = own[1];
    /** The <Route>s around this place: their whole path. */
    const around: (string | undefined)[] = [];
    for (const m of matches(/<(\/?)(?:\w+\.)?(Screen|Route)\b/g, mask)) {
      if (m[1]) {
        if (m[2] === 'Route') around.pop();
        continue;
      }
      const next = mask.slice(m.index + 5).search(/<(?:\w+\.)?(?:Screen|Route)\b/);
      const tag = code.slice(m.index, m.index + Math.min(next < 0 ? 600 : next + 5, 600));
      const key = new RegExp(`\\b(?:name|path)=\\{?\\s*${ARG}`).exec(tag);
      const comp = /\b(?:component|element|render)=\{([\s\S]*)/.exec(tag);
      const parent = around[around.length - 1];
      const ref = key ? refOf(key, 1) : { text: parent || '/' };
      if (m[2] === 'Route') {
        if (ref.text !== undefined) ref.text = inside(parent, ref.text);
        if (!closesItself(mask, m.index)) around.push(key ? ref.text : parent);
      }
      // `element={<Guard><Page/></Guard>}`: keep all names, link.ts takes the innermost screen.
      if (comp && (key || /\bindex\b/.test(tag))) {
        const from = m.index + comp.index + comp[0].indexOf('{');
        const value = code.slice(from, Math.min(matchBracket(mask, from), m.index + tag.length + 200));
        def(ref, value, m[2] === 'Route');
      }
    }
    const nested = nestedPaths(c);
    for (const m of matches(new RegExp(`\\b(?:path:\\s*${STR}|index:\\s*true\\b)(?:(?!\\b(?:path|index):)[\\s\\S]){0,160}?\\b(?:element|[cC]omponent):\\s*(<?[\\w./]+)`, 'g'), code)) {
      // `element: <Guard><Page/></Guard>,` up to the comma: as above, all names.
      const from = m.index + m[0].length - m[4].length;
      let to = from;
      while (to < mask.length && to < from + 400 && !',}])'.includes(mask[to])) to = '{[('.includes(mask[to]) ? matchBracket(mask, to) : to + 1;
      def({ text: nested.get(m.index) ?? m[1] ?? m[2] ?? m[3] ?? '/' }, code.slice(from, to), true);
    }
    // Vue: component: () => import('./About.vue'). Angular: loadComponent: () => import('./about').then((m) => m.About)
    const lazy = `\\b(?:component|loadComponent|Component):\\s*\\(\\)\\s*=>\\s*import\\(\\s*(?:/\\*[^*]*\\*/\\s*)?['"]([^'"\\n]+)['"]\\s*\\)(?:\\s*\\.then\\(\\s*\\(?\\w+\\)?\\s*=>\\s*\\w+\\.(\\w+))?`;
    for (const m of matches(new RegExp(`\\bpath:\\s*${STR}(?:(?!\\bpath:)[\\s\\S]){0,160}?${lazy}`, 'g'), code)) {
      const parts = m[4].replace(/\.\w+$/, '').split('/').filter((p) => /\w/.test(p) && p !== 'index');
      let name = m[5] ?? (parts.at(-1) ?? 'Page').replace(/(?:^|\W+)(\w)/g, (_, x: string) => x.toUpperCase());
      while (f.bindings[name] && f.bindings[name] !== m[4]) name += '2';
      f.bindings[name] = m[4];
      f.navDefs.push({ key: { text: nested.get(m.index) ?? m[1] ?? m[2] ?? m[3] }, components: [name], path: true });
    }
    // const go = useNavigate()
    const go = [...matches(/\b(?:const|let)\s+(\w+)\s*=\s*useNavigate\(/g, mask)].map((m) => `${m[1]}|`).join('');
    for (const m of matches(new RegExp(`\\b(?:${go}navigate|navigation\\??\\.(?:navigate|push|replace)|router\\.(?:push|replace)|redirect|history\\.push)\\(\\s*(?:\\{\\s*pathname:\\s*)?${ARG}`, 'g'), code)) nav(m.index, address(m, 1));
    for (const m of matches(new RegExp(`\\b(?:href|to)=\\{?\\s*${ARG}`, 'g'), code)) nav(m.index, address(m, 1));
    for (const m of matches(/\breset\(\s*\{[\s\S]{0,120}?name:\s*['"](\w+)['"]/g, code)) nav(m.index, { text: m[1] });
  } else if (f.lang === 'dart') {
    const starts = [...matches(/\b(?:GetPage|GoRoute)\s*(?:<[^>]*>)?\(/g, mask)];
    const around: { end: number; path?: string }[] = [];
    starts.forEach((m, i) => {
      const close = matchBracket(mask, m.index + m[0].length - 1);
      const body = code.slice(m.index + m[0].length, Math.min(starts[i + 1]?.index ?? Infinity, close));
      const value = /\b(?:page|builder|pageBuilder):([\s\S]*)/.exec(body);
      if (!m[0].startsWith('GoRoute')) {
        const key = new RegExp(`\\b(?:name|path):\\s*${ARG}`).exec(body);
        if (key && value) def(refOf(key, 1), value[1], true);
        return;
      }
      while (around.length && around[around.length - 1].end <= m.index) around.pop();
      const [path, name] = ['path', 'name'].map((word) => new RegExp(`\\b${word}:\\s*${ARG}`).exec(body));
      const ref = path ? refOf(path, 1) : {};
      if (ref.text !== undefined) ref.text = inside(around[around.length - 1]?.path, ref.text);
      around.push({ end: close, path: ref.text });
      if (path && value) def(ref, value[1], true);
      if (name && value) def(refOf(name, 1), value[1], false); // context.goNamed('login')
    });
    // The first pattern starts at every word, the check only at colons.
    if (/:\s*\(\s*(?:BuildContext\s+)?\w+\s*\)\s*=>/.test(code)) for (const m of matches(new RegExp(`${ARG}\\s*:\\s*\\(\\s*(?:BuildContext\\s+)?\\w+\\s*\\)\\s*=>\\s*(?:const\\s+)?([A-Z]\\w+)`, 'g'), code)) def(refOf(m, 1), m[5], true);
    for (const m of matches(new RegExp(`\\b(?:Get\\.(?:toNamed|offNamed|offAllNamed|offAndToNamed)|pushNamed|pushReplacementNamed|pushNamedAndRemoveUntil|popAndPushNamed|(?:context|router|GoRouter\\.of\\(context\\))\\.(?:go|push|replace|goNamed|pushNamed))\\(\\s*(?:context\\s*,\\s*)?${ARG}`, 'g'), code)) nav(m.index, address(m, 1));
    for (const m of matches(/\b(?:Get\.(?:to|off|offAll)|(?:MaterialPageRoute|CupertinoPageRoute|PageRouteBuilder)(?:<[^>]*>)?)\(([\s\S]{0,220}?)=>\s*(?:const\s+)?([A-Z]\w+)/g, code)) nav(m.index, { constant: m[2] });
  } else if (f.lang === 'swift') {
    for (const m of matches(/\bNavigationLink\([\s\S]{0,120}?\b([A-Z]\w+(?:View|Screen))\(/g, code)) nav(m.index, { constant: m[1] });
  } else if (f.lang === 'jvm') {
    for (const m of matches(/\bIntent\(\s*[\w@.]+\s*,\s*(\w+)::class/g, code)) nav(m.index, { constant: m[1] });
    for (const m of matches(new RegExp(`\\bnavigate\\(\\s*${ARG}`, 'g'), code)) nav(m.index, refOf(m, 1));
    for (const m of matches(new RegExp(`\\bcomposable\\(\\s*(?:route\\s*=\\s*)?${ARG}[^{]*\\{`, 'g'), code)) {
      const open = m.index + m[0].length - 1;
      def(refOf(m, 1), code.slice(open, matchBracket(mask, open)), true);
    }
  }
}
