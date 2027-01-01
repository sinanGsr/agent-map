// The columns of each table, read from the code that declares it (SQL, ORM models) or, for document
// databases without a schema, from the objects written to it. Same approach as extract.ts: regexes on
// cleaned text. Only names and types leave this file, never values. When in doubt a column is left out:
// a missing column is a small gap, a wrong one is a lie on the map.
import { clean, type Cleaned, type Lang } from './text';
import type { Column } from '../shared/flow';

export interface ColumnFact {
  /** Table or collection, named the way extract.ts names it. */
  table: string;
  columns: Column[];
}

const MAX_COLUMNS = 60;
/** No Python class is read further than this. */
const MAX_BODY = 40_000;

type Add = (table: string, name: string, type?: string) => void;
interface Range {
  start: number;
  end: number;
}

/** Cleaned text plus, for every opening bracket, the position just after its partner (0: never closed). */
interface Source extends Cleaned {
  ends: Int32Array;
}

export function extractColumns(cleaned: Cleaned, lang: Lang): ColumnFact[] {
  const c = pairBrackets(cleaned);
  const tables = new Map<string, Map<string, Column>>();
  const add: Add = (table, name, type) => {
    let columns = tables.get(table);
    if (!columns) tables.set(table, (columns = new Map()));
    if (!columns.has(name) && columns.size < MAX_COLUMNS) columns.set(name, type ? { name, type } : { name });
  };

  if (lang === 'prisma') prisma(c, add);
  else {
    if (lang === 'sql') sql(c, add);
    sqlInStrings(c, lang, add);
  }
  if (lang === 'js') {
    drizzle(c, add);
    typeorm(c, add);
    mongoose(c, add);
    sequelize(c, add);
  }
  if (lang === 'py') {
    sqlalchemy(c, add);
    django(c, add);
  }
  if (lang === 'js' || lang === 'dart') firebase(c, lang, add);
  return [...tables].map(([table, columns]) => ({ table, columns: [...columns.values()] }));
}

// ---------- helpers ----------

function* matches(re: RegExp, s: string): Generator<RegExpExecArray> {
  re.lastIndex = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    yield m;
    if (m[0] === '') re.lastIndex++;
  }
}

/** Like `matches` on the code, minus hits inside string literals (those are blank in the mask). */
function* codeMatches(re: RegExp, c: Source): Generator<RegExpExecArray> {
  for (const m of matches(re, c.code)) if (c.mask[m.index] === c.code[m.index]) yield m;
}

/** Done once per file: looking for the partner at every use gets slow when a huge file never closes one. */
function pairBrackets(c: Cleaned): Source {
  const ends = new Int32Array(c.mask.length);
  const open: number[] = [];
  for (let i = 0; i < c.mask.length; i++) {
    const ch = c.mask[i];
    if (ch === '(' || ch === '[' || ch === '{') open.push(i);
    else if ((ch === ')' || ch === ']' || ch === '}') && open.length) ends[open.pop()!] = i + 1;
  }
  return { ...c, ends };
}

/** Split a range at its top-level commas. */
function split(mask: string, start: number, end: number): Range[] {
  const out: Range[] = [];
  let depth = 0;
  let from = start;
  for (let i = start; i < end; i++) {
    const ch = mask[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      out.push({ start: from, end: i });
      from = i + 1;
    }
  }
  if (mask.slice(from, end).trim()) out.push({ start: from, end });
  return out;
}

/** What is between the bracket at `open` and its partner, split at the commas. Nothing if it is never closed. */
const parts = (c: Source, open: number) => (c.ends[open] ? split(c.mask, open + 1, c.ends[open] - 1) : []);

interface Entry {
  key: string;
  quoted: boolean;
  /** The value. Empty for the shorthand `{ name }`. */
  value: string;
  /** Position of the value's first character. */
  at: number;
}

/** Top-level `key: value` pairs of the object literal at `open`. Spreads and computed keys are skipped. */
function entries(c: Source, open: number): Entry[] {
  const out: Entry[] = [];
  for (const r of parts(c, open)) {
    let start = r.start;
    // Dart: `if (bio != null) 'bio': bio`
    const condition = /^\s*if\s*\(/.exec(c.mask.slice(start, r.end));
    if (condition) start = c.ends[start + condition[0].length - 1] || r.end;
    const text = c.code.slice(start, r.end);
    const m = /^\s*(?:'([^'\n]{1,100})'|"([^"\n]{1,100})"|([A-Za-z_$][\w$]*))\s*(:|$)/.exec(text);
    if (!m || (m[4] === '' && m[3] === undefined)) continue;
    const value = text.slice(m[0].length);
    const pad = value.length - value.trimStart().length;
    out.push({ key: m[1] ?? m[2] ?? m[3], quoted: m[3] === undefined, value: value.trim(), at: start + m[0].length + pad });
  }
  return out;
}

const literal = (s: string | undefined) => /^\s*(['"])([\w$ -]{1,100})\1/.exec(s ?? '')?.[2];

/** `DataTypes.DECIMAL(10, 2)` -> "DECIMAL(10,2)". Arguments other than numbers could be values: dropped. */
function typeName(s: string): string | undefined {
  const m = /^\s*(?:\w+\.){0,4}([A-Za-z_]\w{0,40})(?:\(([\d\s,]{1,20})\))?/.exec(s);
  return m ? m[1] + (m[2]?.trim() ? `(${m[2].replace(/\s/g, '')})` : '') : undefined;
}

// ---------- SQL ----------

const NAME = '(?:["`]?\\w+["`]?\\.)?["`]?(\\w+)["`]?'; // the same names as sqlTables in extract.ts
const CREATE = new RegExp(`\\bCREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${NAME}\\s*\\(`, 'gi');
const ALTER = new RegExp(`\\bALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?${NAME}(?=\\s)`, 'gi');
const HAS_DDL = /\b(?:CREATE|ALTER)\s+(?:UNLOGGED\s+)?TABLE\b/i;

/** Table constraints. KEY, INDEX and EXCLUDE are also fine column names ("key text"), so those need the
 *  shape of a constraint: a list of names in parentheses, which a type such as varchar(20) never has. */
const CONSTRAINT =
  /^\s*(?:(?:PRIMARY|CONSTRAINT|FOREIGN|UNIQUE|CHECK|LIKE)\b|PERIOD\s+FOR\b|EXCLUDE\s*(?:USING\b|\()|(?:(?:FULLTEXT|SPATIAL)\s+)?(?:KEY|INDEX)\s*(?:["`]?\w+["`]?\s*)?(?:USING\s+\w+\s*)?\(\s*["`A-Za-z_]|(?:FULLTEXT|SPATIAL)\s*\()/i;
/** What may follow the name of a column that has no type (SQLite allows that). */
const NO_TYPE = /^(?:NOT|NULL|DEFAULT|PRIMARY|UNIQUE|CHECK|REFERENCES|GENERATED|CONSTRAINT|COLLATE|AS|AUTOINCREMENT)$/i;

function sql(c: Source, add: Add): void {
  for (const m of codeMatches(CREATE, c)) {
    for (const r of parts(c, m.index + m[0].length - 1)) sqlColumn(c.code.slice(r.start, r.end), m[1], add);
  }
  for (const m of codeMatches(ALTER, c)) {
    const start = m.index + m[0].length;
    for (const r of split(c.mask, start, statementEnd(c.mask, start))) {
      const action = /^\s*ADD\s+(COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(c.code.slice(r.start, r.end));
      if (action) sqlColumn(c.code.slice(r.start + action[0].length, r.end), m[1], add);
    }
  }
}

/** The ";", or the next statement when someone forgot it. */
function statementEnd(mask: string, start: number): number {
  const rest = mask.slice(start, start + 8000);
  const stop = rest.search(/;|\b(?:ALTER|CREATE)\s+(?:UNLOGGED\s+)?TABLE\s/i);
  return start + (stop < 0 ? rest.length : stop);
}

function sqlColumn(text: string, table: string, add: Add): void {
  if (CONSTRAINT.test(text)) return;
  const name = /^\s*(?:"([^"\n]{1,63})"|`([^`\n]{1,63})`|\[([^\]\n]{1,63})\]|([A-Za-z_]\w*))(?=\s|$)/.exec(text);
  if (!name) return;
  add(table, name[1] ?? name[2] ?? name[3] ?? name[4], sqlType(text.slice(name[0].length)));
}

function sqlType(s: string): string | undefined {
  const m =
    /^\s*(?:"?\w+"?\.)?"?([A-Za-z_]\w*)"?(\s+(?:precision|varying)\b)?(?:\s*(\([^()]{0,60}\)))?(\s+with(?:out)?\s+time\s+zone\b)?\s*((?:\[\d{0,4}\]){0,3})/i.exec(s);
  if (!m || NO_TYPE.test(m[1])) return undefined;
  let type = m[1] + (m[2] ? ' ' + m[2].trim() : '');
  // The long standard spellings have official short names, which fit on a card.
  if (/^character varying$/i.test(type)) type = 'varchar';
  if (/^\s+with\s/i.test(m[4] ?? '')) type += 'tz';
  // numeric(10,2) and geography(Point,4326) stay; enum('a','b') would show values.
  if (m[3] && /^\([\w\s,]+\)$/.test(m[3])) type += m[3].replace(/\s/g, '');
  return type + m[5];
}

/** SQL inside strings: migrations written in Go or JS, and EXECUTE '...' inside an SQL file. */
function sqlInStrings(c: Source, lang: Lang, add: Add): void {
  if (!HAS_DDL.test(c.code)) return;
  for (let i = 0; i < c.strings.length; i++) {
    let text = c.strings[i].text;
    if (!HAS_DDL.test(text)) continue;
    // "CREATE TABLE x (" + "id int," + ...: glue the pieces that directly follow.
    while (lang !== 'sql' && i + 1 < c.strings.length) {
      const gap = c.mask.slice(c.strings[i].pos + c.strings[i].text.length, c.strings[i + 1].pos);
      if (!/^["'`]{1,3}\s*[+.\\]?\s*[rfbu]?["'`]{1,3}$/.test(gap)) break;
      text += ' ' + c.strings[++i].text;
    }
    if (lang !== 'sql') text = text.replace(/\\[nrt]/g, ' ').replace(/\\(["'`])/g, '$1');
    sql(pairBrackets(clean(text, 'sql')), add);
  }
}

// ---------- Prisma ----------

const PRISMA_SCALARS = new Set('String Int BigInt Float Decimal Boolean DateTime Json Bytes Unsupported'.split(' '));

function prisma(c: Source, add: Add): void {
  // A field is a column if its type is a scalar, an enum or an embedded type. Anything else is a relation,
  // or something declared in another file, where we cannot tell.
  const known = new Set([...matches(/^[ \t]*(?:enum|type)\s+(\w+)\s*\{/gm, c.mask)].map((m) => m[1]));
  for (const m of matches(/^[ \t]*model\s+(\w+)\s*\{/gm, c.mask)) {
    const open = m.index + m[0].length - 1;
    if (!c.ends[open]) continue;
    // Up to the first "}", even one inside a string: extract.ts looks no further for @@map either, and
    // both must arrive at the same name.
    const table = /@@map\(\s*(?:name:\s*)?"([^"]+)"/.exec(c.code.slice(open, c.code.indexOf('}', open)))?.[1] ?? m[1];
    for (const f of matches(/^[ \t]*([A-Za-z]\w*)[ \t]+([A-Za-z]\w*)(\[\])?([^\n]*)/gm, c.code.slice(open + 1, c.ends[open] - 1))) {
      if (!PRISMA_SCALARS.has(f[2]) && !known.has(f[2])) continue;
      add(table, /\s@map\(\s*(?:name:\s*)?"([^"]+)"/.exec(f[4])?.[1] ?? f[1], f[2] + (f[3] ?? ''));
    }
  }
}

// ---------- JS / TS models ----------

function drizzle(c: Source, add: Add): void {
  for (const m of codeMatches(/\b(?:const|let)\s+\w+\s*=\s*(?:pg|mysql|sqlite)Table\(\s*['"](\w+)['"]\s*,/g, c)) {
    // The columns are an object, or a function returning one: (t) => ({ ... })
    const at = m.index + m[0].length;
    const object = /^\s*(?:\(?\s*(?:\w+|\{[^{}]{0,500}\})\s*\)?\s*=>\s*\(\s*)?\{/.exec(c.code.slice(at, at + 800));
    if (!object) continue;
    for (const e of entries(c, at + object[0].length - 1)) {
      const call = /^(?:\w+\.)?(\w+)\(\s*(?:['"](\w+)['"])?/.exec(e.value);
      if (call) add(m[1], call[2] ?? e.key, call[1]);
    }
  }
}

function typeorm(c: Source, add: Add): void {
  for (const m of codeMatches(/@Entity\(\s*(?:(?:name\s*=\s*)?\{?\s*(?:name:\s*)?['"](\w+)['"][^)]*)?\)[\s\S]{0,200}?\bclass\s+(\w+)[^{;]{0,200}\{/g, c)) {
    const open = m.index + m[0].length - 1;
    const body = c.mask.slice(open, c.ends[open]);
    for (const d of matches(/@(?:Primary|PrimaryGenerated|CreateDate|UpdateDate|DeleteDate|Version|ObjectId)?Column\(/g, body)) {
      const args = open + d.index + d[0].length - 1;
      let at = c.ends[args];
      if (!at) continue;
      // Other decorators may stand between this one and the property.
      for (let n = 0; n < 10; n++) {
        const next = /^\s*@\w+(?:\.\w+)?\(/.exec(c.mask.slice(at, at + 300));
        if (!next) break;
        at = c.ends[at + next[0].length - 1] || c.mask.length;
      }
      const property = /^\s*(?:(?:public|private|protected|readonly|declare)\s+){0,3}(\w+)\s*[!?]?\s*(?::\s*([A-Za-z_]\w*(?:\[\])?))?/.exec(c.mask.slice(at, at + 300));
      if (!property) continue;
      let name = property[1];
      let type: string | undefined;
      for (const a of parts(c, args)) {
        const text = c.code.slice(a.start, a.end);
        const first = literal(text);
        if (first && first !== 'increment') type = first; // @Column('varchar'), @PrimaryGeneratedColumn('uuid')
        if (!text.trimStart().startsWith('{')) continue;
        for (const o of entries(c, a.start + text.indexOf('{'))) {
          if (o.key === 'name') name = literal(o.value) ?? name;
          if (o.key === 'type') type = literal(o.value) ?? type;
        }
      }
      add(m[1] ?? m[2], name, type ?? property[2]);
    }
  }
}

function mongoose(c: Source, add: Add): void {
  if (!/mongoose/.test(c.code)) return;
  const schemas = new Map<string, number>();
  for (const m of matches(/\b(?:const|let|var)\s+(\w+)\s*(?::[^=;]{0,200})?=\s*new\s+(?:\w+\.)?Schema\s*(?:<[^()]{0,200}>)?\(\s*\{/g, c.mask)) {
    schemas.set(m[1], m.index + m[0].length - 1);
  }
  for (const m of codeMatches(/\bmodel(?:<[^(]{0,200}>)?\(\s*['"](\w+)['"]\s*,\s*(?:(new\s+(?:\w+\.)?Schema\s*(?:<[^()]{0,200}>)?\(\s*\{)|(\w+))/g, c)) {
    const open = m[2] ? m.index + m[0].length - 1 : schemas.get(m[3]);
    if (open === undefined) continue;
    for (const e of entries(c, open)) add(m[1], e.key, mongooseType(c, e));
  }
}

/** `String`, `{ type: String }`, `[String]`. Nested documents have no type name of their own. */
function mongooseType(c: Source, e: Entry): string | undefined {
  if (e.value.startsWith('{')) {
    const type = entries(c, e.at).find((x) => x.key === 'type');
    return type && !type.value.startsWith('{') ? mongooseType(c, type) : undefined;
  }
  const list = /^\[\s*([\w.]+)\s*\]/.exec(e.value);
  if (list) return `${typeName(list[1])}[]`;
  return /^[A-Za-z]/.test(e.value) ? typeName(e.value) : undefined;
}

function sequelize(c: Source, add: Add): void {
  for (const m of codeMatches(/\bsequelize\.define\(\s*['"](\w+)['"]\s*,\s*\{/g, c)) {
    for (const e of entries(c, m.index + m[0].length - 1)) {
      const options = e.value.startsWith('{') ? entries(c, e.at) : [];
      const type = options.length ? options.find((o) => o.key === 'type')?.value : e.value;
      const isType = type && /^(?:\w+\.)*[A-Z]/.test(type);
      add(m[1], literal(options.find((o) => o.key === 'field')?.value) ?? e.key, isType ? typeName(type) : undefined);
    }
  }
}

// ---------- Python models ----------

/** End of the class whose header contains `pos`: the next line that starts at the margin. */
function classEnd(mask: string, pos: number): number {
  const next = mask.slice(pos, pos + MAX_BODY).search(/\n[^\s)\]}]/);
  return next < 0 ? Math.min(mask.length, pos + MAX_BODY) : pos + next;
}

function sqlalchemy(c: Source, add: Add): void {
  const classes = [...matches(/^class\s+\w+/gm, c.mask)].map((m) => m.index);
  let current = -1;
  for (const t of matches(/^([ \t]+)__tablename__\s*=\s*['"](\w+)['"]/gm, c.code)) {
    while (classes[current + 1] < t.index) current++;
    if (current < 0) continue;
    const start = classes[current];
    // `name = Column(String)`, `name: Mapped[str] = mapped_column(...)`, `name: Mapped[str]`
    const line = /^([ \t]+)([A-Za-z]\w*)[ \t]*(?::[ \t]*([^\n=]{1,120}))?(?:=[ \t]*([\w.]+)(\()?)?/gm;
    for (const m of matches(line, c.mask.slice(start, classEnd(c.mask, start)))) {
      if (m[1].length !== t[1].length) continue; // inside a method or a multi-line call
      const mapped = /^(?:\w+\.)?Mapped\[\s*(?:(?:\w+\.)?Optional\[\s*)?([\w.]+)/.exec(m[3] ?? '')?.[1];
      if (!m[4]) {
        if (mapped) add(t[2], m[2], typeName(mapped));
        continue;
      }
      if (!m[5] || !/^(?:\w+\.)*(?:Column|mapped_column)$/.test(m[4])) continue; // relationship(), constants
      const args = parts(c, start + m.index + m[0].length - 1).slice(0, 2).map((r) => c.code.slice(r.start, r.end));
      const name = literal(args[0]); // Column('user_name', String)
      const type = args.find((a) => /^\s*(?:\w+\.)*[A-Z]\w*\s*(?:\(|$)/.test(a) && !/^\s*(?:\w+\.)*(?:ForeignKey|Identity|Sequence|Computed)\b/.test(a));
      add(t[2], name ?? m[2], typeName(type ?? mapped ?? ''));
    }
  }
}

function django(c: Source, add: Add): void {
  for (const m of matches(/^class\s+(\w+)\([^)]*\bmodels\.Model\b[^)]*\)\s*:/gm, c.mask)) {
    const start = m.index + m[0].length;
    const body = c.mask.slice(start, classEnd(c.mask, start));
    const indent = /\n([ \t]+)\S/.exec(body)?.[1].length;
    for (const f of matches(/^([ \t]+)(\w+)[ \t]*(?::[^\n=]{1,120})?=[ \t]*(?:\w+\.)*(\w*Field|ForeignKey)\(/gm, body)) {
      if (f[1].length !== indent || f[3] === 'ManyToManyField') continue; // many-to-many lives in its own table
      const args = parts(c, start + f.index + f[0].length - 1).map((r) => c.code.slice(r.start, r.end));
      const column = args.map((a) => /^\s*db_column\s*=\s*['"](\w+)['"]/.exec(a)?.[1]).find(Boolean);
      add(m[1], column ?? f[2], f[3]);
    }
  }
}

// ---------- Firestore and Firebase Realtime Database ----------

/** A place in the database: "users/*" is any user. "*" stands for everything that is not plain text. */
interface Place {
  store: 'firestore' | 'rtdb';
  path: string[];
  /** Position just after the expression. */
  end: number;
  /** The call that ended the chain, if it was a write: its "(" and method. */
  write?: { open: number; method: string };
}

function firebase(c: Source, lang: Lang, add: Add): void {
  const { code, mask } = c;
  const firestore = /firestore|firebase/i.test(code) || /\.collection\(/.test(code);
  const rtdb = /firebase\/database|firebase_database|admin\.database\(|getDatabase|\bdatabase\(\)|FirebaseDatabase|\bdb\.ref\(/.test(code);
  if (!firestore && !rtdb) return;

  const write = (place: Place, method: string, object: Range | undefined) => {
    const table = object && tableOf(place, method);
    if (!table) return;
    // Dart: <String, dynamic>{ ... }. Its comma ends the range too early, so look past object.end.
    const open = /^\s*(?:const\s+)?(?:<[\w\s,?<>]{1,80}>\s*)?\{/.exec(mask.slice(object.start, object.start + 1000));
    if (!open) return;
    for (const e of entries(c, object.start + open[0].length - 1)) {
      if (lang === 'dart' && !e.quoted) continue; // a bare key is a variable in Dart
      if (/^(?:\w+\.)*(?:FieldValue\.delete|deleteField)\(/.test(e.value)) continue; // removes the field
      // update({'address.city': x}) changes a part of the field "address".
      const key = /^update/.test(method) ? e.key.split('.')[0] : e.key;
      if (/^[\w-]+$/.test(key) && !(e.key.includes('/') || e.key.includes('$'))) add(table, key);
    }
  };

  // db.collection('users').doc(id).set({...}), db.ref('users/' + id).update({...})
  for (const m of matches(/\.\s*(?:collection|ref)\s*(?:<[^()]{0,200}>)?\(/g, mask)) {
    const place = placeAt(c, m.index, m.index + m[0].length - 1);
    if (place?.write) write(place, place.write.method, parts(c, place.write.open)[0]);
  }
  // setDoc(doc(db, 'users', id), {...}), batch.set(db.collection('users').doc(), {...}), set(ref(db, 'x'), {...})
  for (const m of matches(/\b(set|add|update|push|setDoc|addDoc|updateDoc)\s*(?:<[^()]{0,200}>)?\(/g, mask)) {
    const open = m.index + m[0].length - 1;
    const root = /^\s*(?:[\w.!?]|\(\)){0,120}?\b(?:collection|doc|ref)\s*(?:<[^()]{0,200}>)?\(/.exec(mask.slice(open + 1, open + 500));
    if (!root) continue;
    const args = parts(c, open);
    const at = open + 1 + root[0].search(/\b(?:collection|doc|ref)\s*(?:<[^()]*>)?\($/);
    const place = placeAt(c, at, open + root[0].length);
    if (place && args.length > 1 && !place.write && !mask.slice(place.end, args[0].end).trim()) write(place, m[1], args[1]);
  }
}

/** Follow the chain that starts with the collection/doc/ref call at `at`, whose "(" is at `open`. */
function placeAt(c: Source, at: number, open: number): Place | undefined {
  const { mask } = c;
  const kind = /\w+/.exec(mask.slice(at, at + 40))![0];
  const args = parts(c, open);
  const store = kind === 'ref' ? 'rtdb' : 'firestore';
  const method = mask[at] === '.';
  let path: string[];
  const inner = kind === 'doc' && args[0] && /^\s*collection\s*(?:<[^()]{0,200}>)?\(/.exec(mask.slice(args[0].start, args[0].end));
  if (inner) {
    // doc(collection(db, 'users'), id)
    const parent = placeAt(c, args[0].start + inner[0].search(/\S/), args[0].start + inner[0].length - 1);
    if (!parent) return undefined;
    path = [...parent.path, '*'];
  } else {
    // db.collection('users') or collection(db, 'users'): without a receiver the database is an argument.
    const own = method || /\.\s*$/.test(mask.slice(Math.max(0, at - 20), at)) ? args.slice(0, 1) : args.slice(1);
    path = own.flatMap((r) => segments(c, r));
  }
  if (!path.length) return undefined;

  let end = c.ends[open];
  for (;;) {
    const next = /^\s*[!?]?\.\s*(\w+)\s*(?:<[^()]{0,200}>)?\(/.exec(mask.slice(end, end + 1000));
    if (!next || !end) return end ? { store, path, end } : undefined;
    const paren = end + next[0].length - 1;
    const first = parts(c, paren)[0] as Range | undefined;
    const name = next[1];
    if (name === 'collection' && first) path = segments(c, first); // a subcollection is a table of its own
    else if (name === 'doc' && store === 'firestore') path = [...path, '*'];
    else if (name === 'child' && first) path = [...path, ...segments(c, first)];
    else if (name === 'push' && !first) path = [...path, '*']; // push().set({...})
    else if (/^(?:set|add|update|push)$/.test(name)) return { store, path, end, write: { open: paren, method: name } };
    else if (name !== 'withConverter') return undefined;
    end = c.ends[paren];
  }
}

/** `'users/' + uid` and `users/${uid}` -> ["users", "*"] */
function segments(c: Source, r: Range): string[] {
  const text = c.code.slice(r.start, r.end).trim();
  const plain = text
    .replace(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`|[^'"`]+/g, (part, a, b, t) => {
      const string = a ?? b ?? t;
      if (string !== undefined) return string.replace(/\$\{[^}]*\}|\$\w+/g, '*');
      return /^[\s+]*$/.test(part) ? '' : '*';
    });
  return plain.split('/').filter(Boolean).map((s) => (s.includes('*') ? '*' : s));
}

/** The table whose records a write goes to, or nothing if it lands deeper inside a record. */
function tableOf({ store, path }: Place, method: string): string | undefined {
  const [table, ...rest] = path;
  if (!table || !/^[\w.-]+$/.test(table)) return undefined;
  if (store === 'firestore') return rest.length === (/^add/.test(method) ? 0 : 1) ? table : undefined;
  // messages/<chat>/<message> still holds messages; users/<id>/settings does not hold users.
  return rest.slice(method === 'push' ? 0 : 1).every((s) => s === '*') ? table : undefined;
}
