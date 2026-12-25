// Which visible pieces (title, inputs, buttons, lists…) a source file puts on the screen, for the small
// preview on a screen card. Like extract.ts this works on one file, with regexes on cleaned text. It does
// not have to be complete: a missing piece is fine, a wrong or technical label ("auth.login.title") is not.
import { callArgs, matchBracket, type Cleaned, type Lang } from './text';
import type { WireItem } from '../shared/flow';

/** `pos` is the position in the source, so the caller can tell which component the piece belongs to. */
export interface WireFact extends WireItem {
  pos: number;
}

type Kind = WireItem['kind'];
type Range = [start: number, end: number];

const MAX_ITEMS = 40;
const MAX_LABEL = 40;
/** How far we look for the end of an element or call. Keeps broken or generated files from costing
 *  "file size x matches". */
const WINDOW = 30_000;

export function extractWire(c: Cleaned, lang: Lang): WireFact[] {
  const out = new Collector();
  if (lang === 'js') markup(c, out);
  else if (lang === 'dart' && /Widget\b|\bState</.test(c.mask)) callStyle(c, lang, out);
  else if (lang === 'swift' && /\bsome\s+View\b/.test(c.mask)) callStyle(c, lang, out);
  else if (lang === 'jvm' && /@Composable\b/.test(c.mask)) callStyle(c, lang, out);
  // On the web an unmarked first text is mostly a hint or a link; in apps headings are plain texts.
  return out.finish(lang !== 'js' || /['"]react-native['"]/.test(c.code));
}

// ---------- collecting ----------

class Collector {
  private facts: WireFact[] = [];
  private hidden: Range[] = [];

  add(kind: Kind, pos: number, label?: string): void {
    this.facts.push(label === undefined ? { kind, pos } : { kind, label, pos });
  }

  /** Dialogs, menus, snackbars: in the file, but not on the screen when it opens. */
  hide(start: number, end: number): void {
    this.hidden.push([start, end]);
  }

  finish(promoteLead: boolean): WireFact[] {
    // "Loading…" is a passing state, not what the screen looks like.
    const facts = this.facts.filter((f) => f.kind !== 'text' || !f.label || f.label.length === MAX_LABEL || !BUSY.test(f.label));
    const visible = facts.filter((f) => !this.hidden.some(([a, b]) => a <= f.pos && f.pos < b));
    // A file that is nothing but a dialog should still show what is in the dialog.
    let list = (visible.length ? visible : facts).sort((a, b) => a.pos - b.pos);
    list = withoutRepeats(labelToggles(list));
    // No heading recognised: a text above everything else serves as one.
    const lead = list.find((f) => f.kind !== 'image');
    if (promoteLead && lead?.kind === 'text' && !/[.…]$/.test(lead.label ?? '') && !list.some((f) => f.kind === 'title')) lead.kind = 'title';
    // Too many: plain texts say the least about a screen, so they go first, from the bottom up.
    for (let i = list.length - 1; i >= 0 && list.length > MAX_ITEMS; i--) if (list[i].kind === 'text') list.splice(i, 1);
    return list.slice(0, MAX_ITEMS);
  }
}

/** A switch and its caption are usually two widgets side by side: make them one item. */
function labelToggles(list: WireFact[]): WireFact[] {
  const used = new Set<WireFact>();
  list.forEach((f, i) => {
    if (f.kind !== 'toggle' || f.label) return;
    const near = (o: WireFact | undefined) => o?.kind === 'text' && !used.has(o) && Math.abs(o.pos - f.pos) < 600;
    const caption = [list[i + 1], list[i - 1]].find(near);
    if (!caption) return;
    f.label = caption.label;
    used.add(caption);
  });
  return list.filter((f) => !used.has(f));
}

/** The same header in the loading, error and normal branch is one header on the screen. */
function withoutRepeats(list: WireFact[]): WireFact[] {
  const out: WireFact[] = [];
  let run = 0;
  for (const f of list) {
    const last = out[out.length - 1];
    run = last && last.kind === f.kind && last.label === f.label ? run + 1 : 0;
    const allowed = f.label !== undefined || f.kind === 'title' || f.kind === 'list' ? 1 : 3;
    if (run < allowed) out.push(f);
  }
  return out;
}

// ---------- labels ----------

const ENTITIES: Record<string, string> = {
  amp: '&', nbsp: ' ', quot: '"', apos: "'", '#39': "'", '#x27': "'", rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”',
  hellip: '…', mdash: '—', ndash: '–', middot: '·', copy: '©', rarr: '→', larr: '←', lt: '<', gt: '>',
};

/** The text as the user reads it, or undefined when it is a key, a path, or has a value filled in. */
function plain(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let s = raw.slice(0, 300);
  if (/\0|\$[A-Za-z_{]|\\\(|[{}]|:\/\/|<\/?\w/.test(s)) return undefined;
  s = s
    .replace(/\\u\{?([0-9a-fA-F]{4,5})\}?/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\\[nrt]/g, ' ')
    .replace(/\\(.)/g, '$1')
    .replace(/&(#?\w{1,8});/g, (all, name: string) => ENTITIES[name] ?? all)
    .replace(/\s+/g, ' ')
    .trim();
  if (!/\p{L}/u.test(s)) return undefined;
  if (!s.includes(' ')) {
    if (/^[/#.@]/.test(s)) return undefined; // a path, colour or class
    if (/^[\w-]+(?:[._:][\w-]+)+$/.test(s) || /^[a-z][\w.-]*\//.test(s)) return undefined; // auth.login.title, assets/x
    if (/^[a-z]+[A-Z]/.test(s)) return undefined; // camelCase
  }
  return s.length > MAX_LABEL ? s.slice(0, MAX_LABEL - 1).trimEnd() + '…' : s;
}

const BUSY = /(?:\.{3}|…)$/;

/** Text of an expression that is just a string, or `busy ? 'Saving…' : 'Save'`. */
function literal(c: Cleaned, a: number, b: number): string | undefined {
  if (b - a > 1500) return undefined;
  const m = c.mask.slice(a, b);
  // String contents are blank in the mask, so a string is: quote, spaces, quote.
  const whole = /^\s*(?:const\s+)?(["'`]) *\1(\.tr\b(?:\(\))?)?\s*$/.exec(m);
  if (whole) {
    const text = plain(c.code.slice(a + m.indexOf(whole[1]) + 1, a + m.lastIndexOf(whole[1])));
    // 'login'.tr is a translation key, 'Log in'.tr is the text itself.
    return whole[2] && text && !/^\p{Lu}|\s/u.test(text) ? undefined : text;
  }
  const choice = /\?\s*(["'`]) *\1\s*:\s*(["'`]) *\2\s*$/.exec(m);
  if (!choice) return undefined;
  const end2 = m.lastIndexOf(choice[2]);
  const start2 = m.lastIndexOf(choice[2], end2 - 1);
  const start1 = m.indexOf(choice[1], choice.index);
  const second = plain(c.code.slice(a + start2 + 1, a + end2));
  const first = plain(c.code.slice(a + start1 + 1, a + m.indexOf(choice[1], start1 + 1)));
  return second && !BUSY.test(second) ? second : (first ?? second);
}

/** matchBracket with a limit. */
const closeOf = (mask: string, open: number) => open + matchBracket(mask.slice(open, open + WINDOW), 0);

// ---------- names, shared by all frameworks ----------

const INPUT =
  /(?:Input|TextField|TextFormField|InputField|FormInput|Text[aA]rea|SearchBar|SearchField|SecureField|PasswordField|DatePicker|TimePicker|Combobox|Autocomplete|Select|SelectField|TextEditor|Pinput|Pin\w{0,10}Field|DropdownButton|DropdownButtonFormField)$/;
const BUTTON = /(?:Button|Btn|CTA)$/;
/** Buttons that show only an icon. */
const ICON_BUTTON = /(?:Icon|Back|Close|FloatingAction|Fab|Menu|Popup|PopupMenu)(?:Button|Btn)$/;
const TOGGLE = /^(?:\w*(?:Switch|Checkbox|CheckBox|Toggle)|Radio|RadioButton|(?:Switch|Checkbox|Radio)ListTile)$/;
const MAP = /^(?:\w*MapView|GoogleMap|FlutterMap|MapboxMap|MapWidget|AppleMap|MapContainer|MapGL|(?!Site)[A-Z]\w*[a-z]Map)$/;
const CHART = /(?:Chart|Sparkline)$/;
const HEADER = /(?:Header|PageTitle|ScreenTitle|Heading|AppBar|TopBar|NavBar|NavigationBar)$/;
const NOT_A_PAGE_HEADER = /^(?:Table|Dialog|Modal|Sheet|Drawer|Popover|Alert|Accordion|Sidebar|Toast|Chart|List)/;
/** Cards and rows that show the title they are given. */
const BLOCK = /(?:Card|Tile|Section|Row|Item|Banner|EmptyState|SectionHeader|CardHeader|SectionTitle|CardTitle)$/;
const LABEL_ARGS = ['label', 'labelText', 'title', 'text', 'buttonText', 'btnText'];
const INPUT_ARGS = ['label', 'labelText', 'floatingLabel', 'title', 'placeholder', 'hint', 'hintText', 'placeholderText'];

// ---------- JSX, Vue, Svelte ----------

interface Tag {
  /** Normalised: "v-text-field" -> TextField, "Tabs.List" -> TabsList, "motion.h1" -> h1. */
  name: string;
  raw: string;
  start: number;
  /** Just after ">". */
  end: number;
  self: boolean;
  attrs: Map<string, { start: number; end: number; quoted: boolean }>;
}

const VOID = /^(?:img|input|br|hr|link|meta)$/;

function normalName(raw: string): string {
  let n = raw.replace(/^(?:motion|Animated|chakra|styled)\./, '').replace(/\.Root$/, '').replace(/\./g, '');
  if (n.includes('-')) {
    n = n.replace(/^(?:v|el|q|a|ion|n|b|p|app|base|ui|mat|van)-/, '').replace(/(?:^|-)(\w)/g, (_, ch: string) => ch.toUpperCase());
  }
  return n;
}

/** Read the opening tag at `lt`. Undefined when it turns out not to be one (`a <b;`). */
function tagAt(c: Cleaned, lt: number): Tag | undefined {
  const { mask } = c;
  const raw = /^[A-Za-z][\w.-]*/.exec(mask.slice(lt + 1, lt + 80))?.[0];
  if (!raw) return undefined;
  const tag: Tag = { name: normalName(raw), raw, start: lt, end: 0, self: false, attrs: new Map() };
  const stop = Math.min(mask.length, lt + WINDOW);
  let i = lt + 1 + raw.length;
  if (mask[i] === '<') i = mask.indexOf('>', i) + 1 || stop; // <Table<Row> data=…>
  while (i < stop) {
    const ch = mask[i];
    if (ch === '>') {
      tag.end = i + 1;
      return tag;
    }
    if (ch === '/' && mask[i + 1] === '>') {
      tag.end = i + 2;
      tag.self = true;
      return tag;
    }
    if (ch === '{') i = closeOf(mask, i);
    else if (/[\w:@#$]/.test(ch)) {
      const from = i;
      while (i < stop && /[\w:@#$.-]/.test(mask[i])) i++;
      const name = mask.slice(from, i);
      let v = i;
      while (/\s/.test(mask[v] ?? '')) v++;
      if (mask[v] !== '=') {
        tag.attrs.set(name, { start: i, end: i, quoted: true });
        continue;
      }
      v++;
      while (/\s/.test(mask[v] ?? '')) v++;
      if (mask[v] === '"' || mask[v] === "'") {
        const e = mask.indexOf(mask[v], v + 1);
        if (e < 0) return undefined;
        tag.attrs.set(name, { start: v + 1, end: e, quoted: true });
        i = e + 1;
      } else if (mask[v] === '{') {
        i = closeOf(mask, v);
        tag.attrs.set(name, { start: v + 1, end: i - 1, quoted: false });
      } else {
        i = v;
        while (i < stop && /[^\s>]/.test(mask[i])) i++;
        tag.attrs.set(name, { start: v, end: i, quoted: true });
      }
    } else if (/[\s/]/.test(ch)) i++;
    else return undefined;
  }
  return undefined;
}

const tagRes = new Map<string, RegExp>();

/** Where the content of the element ends, and where the element ends. */
function elementEnd(c: Cleaned, tag: Tag): { inner: number; end: number } {
  const none = { inner: tag.end, end: tag.end };
  if (tag.self || VOID.test(tag.raw)) return none;
  let re = tagRes.get(tag.raw);
  if (!re) tagRes.set(tag.raw, (re = new RegExp(`<(/?)${tag.raw.replace(/\./g, '\\.')}(?![\\w.-])`, 'g')));
  let depth = 1;
  for (const m of matches(re, c.mask.slice(tag.end, tag.end + WINDOW))) {
    const at = tag.end + m.index;
    if (!m[1]) {
      if (!(tagAt(c, at)?.self ?? true) && ++depth > 60) return none; // broken file: nothing is nested this deep
    } else if (--depth === 0) {
      return { inner: at, end: (c.mask.indexOf('>', at) + 1) || c.mask.length };
    }
  }
  return none;
}

function attrText(c: Cleaned, tag: Tag, names: string[]): string | undefined {
  for (const n of names) {
    const a = tag.attrs.get(n);
    const bound = tag.attrs.get(`:${n}`) ?? tag.attrs.get(`v-bind:${n}`);
    const text = a
      ? a.quoted ? plain(c.code.slice(a.start, a.end)) : literal(c, a.start, a.end)
      : bound && plain(/^\s*'([^']{1,200})'\s*$/.exec(c.code.slice(bound.start, bound.end))?.[1]);
    if (text) return text;
  }
  return undefined;
}

const attrCode = (c: Cleaned, tag: Tag, ...names: string[]) =>
  names.map((n) => { const a = tag.attrs.get(n); return a ? c.code.slice(a.start, Math.min(a.end, a.start + 400)) : ''; }).join(' ');
const hasAttr = (tag: Tag, names: string[]) => names.some((n) => tag.attrs.has(n) || tag.attrs.has(`:${n}`));

/** Tags inside a sentence: they do not split the text. */
const INLINE = /^(?:b|strong|em|br|u|mark|wbr)$/;

/** Text between tags. `dynamic`: there is text, but it comes from a variable. */
function elementText(c: Cleaned, from: number, to: number, inlineSpan = false): { label?: string; dynamic: boolean } {
  const runs: string[] = [];
  collectRuns(c, from, to, runs, inlineSpan);
  const labels = runs.map(plain).filter((s): s is string => !!s);
  return { label: labels.find((s) => !BUSY.test(s)) ?? labels[0], dynamic: runs.some((r) => r.includes('\0')) };
}

function collectRuns(c: Cleaned, from: number, to: number, runs: string[], inlineSpan: boolean): void {
  const { mask, code } = c;
  let run = '';
  const flush = () => {
    if (run.trim()) runs.push(run);
    run = '';
  };
  let i = from;
  while (i < to) {
    const ch = mask[i];
    if (ch === '<' && /[A-Za-z/>!]/.test(mask[i + 1] ?? '')) {
      if (mask.startsWith('<!--', i)) {
        const e = mask.indexOf('-->', i);
        i = e < 0 ? to : e + 3;
        continue;
      }
      const tag = tagAt(c, i);
      const name = tag?.name ?? /^<\/?([\w.]*)/.exec(mask.slice(i, i + 40))?.[1] ?? '';
      if (!INLINE.test(name) && !(inlineSpan && /^(?:span|Text)$/.test(name))) flush();
      else run += ' ';
      const icon = tag && (/^(?:svg|style|script|select)$/.test(name) || /material-(?:icons|symbols)|sr-only/.test(attrCode(c, tag, 'className', 'class')));
      i = tag ? (icon ? elementEnd(c, tag).end : tag.end) : mask.indexOf('>', i) + 1 || to;
    } else if (ch === '{') {
      const end = Math.min(closeOf(mask, i), to);
      let [a, b] = [i + 1, end - 1];
      if (mask[a] === '{') [a, b] = [a + 1, b - 1]; // Vue: {{ x }}
      const text = literal(c, a, b);
      if (/[#:/@]/.test(mask[a] ?? '')) flush(); // Svelte: {#if}, {:else}, {/if}
      else if (text) run += text;
      else if (/^\s*(["'`]) *\1\s*$/.test(mask.slice(a, Math.min(b, a + 80))) && !code.slice(a, b).replace(/["'`\s]/g, '')) run += ' '; // {' '}
      else if (/(?:^|[^\w$.)])<[A-Za-z>]/.test(mask.slice(a, b))) {
        flush();
        nestedJsx(c, a, b, runs, inlineSpan);
      } else if (mask.slice(a, b).trim()) run += '\0';
      i = end;
    } else {
      run += code[i];
      i++;
    }
  }
  flush();
}

/** `{busy ? <Spinner /> : <Text>Save</Text>}` or `{busy ? <Spinner /> : 'Save'}` */
function nestedJsx(c: Cleaned, a: number, b: number, runs: string[], inlineSpan: boolean): void {
  let i = a;
  while (i < b) {
    i = c.mask.indexOf('<', i);
    if (i < 0 || i >= b) break;
    const tag = /[\w$.)]/.test(c.mask[i - 1] ?? '') ? undefined : tagAt(c, i);
    if (!tag) {
      i++;
      continue;
    }
    const e = elementEnd(c, tag);
    collectRuns(c, tag.end, Math.min(e.inner, b), runs, inlineSpan);
    i = Math.max(e.end, i + 1);
  }
  const tail = /:\s*(["'`])( *)\1\s*$/.exec(c.mask.slice(Math.max(a, b - 200), b));
  if (tail) {
    const close = c.mask.lastIndexOf(tail[1], b);
    runs.push(c.code.slice(close - tail[2].length, close));
  }
}

const HIDDEN_TAG = /(?:(?:Dialog|Sheet|Drawer|Popover|Menu|Tooltip|HoverCard)Content|Modal|Dialog|Drawer|BottomSheet|Tooltip|Snackbar)$/;
const PRESSABLE = /^(?:Touchable\w*|Pressable\w*|\w*Pressable)$/;
const TAB_LIST = /^(?:TabsList|TabList|TabBar|TabView|TabNavigator|SegmentedControl|SegmentedButtons|BottomNavigation)$/;
const REPEATER = /^(?:FlatList|SectionList|FlashList|VirtualizedList|Animated\.FlatList|\w*FlatList)$/;
const TABLE = /^(?:table|ul|ol|\w*Table|DataGrid|VirtualList)$/;
const IMAGE = /^(?:img|Image|ImageBackground|FastImage|LazyImage|SvgUri|NuxtImg|Img)$/;
const BIG_TEXT = /\btext-(?:2xl|3xl|[4-9]xl)\b/;

function markup(c: Cleaned, out: Collector): void {
  const { mask } = c;
  /** Text of the last <label>, waiting for its input. */
  let caption: { label: string; until: number } | undefined;
  /** A toggle without a caption so far: `<Checkbox /><Label>Remember me</Label>`. */
  let toggleWaiting: { end: number } | undefined;
  const takeCaption = (pos: number) => {
    const label = caption && pos < caption.until ? caption.label : undefined;
    caption = undefined;
    return label;
  };
  const re = /<(?:!--|[A-Za-z])|\.map\(|\{#each\b|\brender\w{0,30}(?:Item|Row|Card)\s*=/g;
  for (const m of matches(re, mask)) {
    const pos = m.index;
    const skipTo = (end: number) => { re.lastIndex = Math.max(end, pos + 1); };
    if (m[0] === '<!--') {
      const e = mask.indexOf('-->', pos);
      skipTo(e < 0 ? mask.length : e);
    } else if (m[0] === '.map(') {
      const end = closeOf(mask, pos + 4);
      const body = mask.slice(pos + 5, end);
      const first = /(?:^|[^\w$.)])<([A-Za-z][\w.]*)/.exec(body)?.[1];
      if (!first) continue; // data, not UI
      if (/^(?:option|Skeleton|\w*(?:Option|SelectItem|MenuItem|Skeleton|PickerItem|Marker|Route|Screen))$/.test(normalName(first))) skipTo(end);
      else if (/^Tab(?:sTrigger)?$/.test(normalName(first))) {
        out.add('tabs', pos);
        skipTo(end);
      } else if (!/<(?:input\b|\w*(?:TextInput|TextField|Input)\b)/.test(body)) {
        // One list instead of the pieces of its row. Inputs made in a loop are shown as inputs.
        out.add('list', pos);
        skipTo(end);
      }
    } else if (m[0] === '{#each') {
      const e = mask.indexOf('{/each', pos);
      if (!/^[^}]{0,300}\}\s*<option/.test(mask.slice(pos, pos + 400))) out.add('list', pos);
      skipTo(e < 0 ? pos : e);
    } else if (m[0].startsWith('render')) {
      // const renderItem = ({ item }) => ( … ): a row of a list, defined away from the list.
      const fn = /=\s*(?:\w+\s*\(\s*)?(?:async\s*)?\([^=]{0,300}\)\s*=>\s*[({]/.exec(mask.slice(pos, pos + 420));
      if (fn && fn.index < 60) skipTo(closeOf(mask, pos + fn.index + fn[0].length - 1));
    } else {
      if (/[\w$.)]/.test(mask[pos - 1] ?? '')) continue; // useState<Mode>, a<b
      const tag = tagAt(c, pos);
      if (tag) element(tag, skipTo);
    }
  }

  function element(tag: Tag, skipTo: (end: number) => void): void {
    const { name, start: pos } = tag;
    const cls = attrCode(c, tag, 'className', 'class');
    let ends: { inner: number; end: number } | undefined;
    const el = () => (ends ??= elementEnd(c, tag));
    const content = () => mask.slice(tag.end, el().inner);
    const text = (inlineSpan = false) => elementText(c, tag.end, el().inner, inlineSpan);
    const emit = (kind: Kind, label?: string) => {
      out.add(kind, pos, label);
      skipTo(el().end);
    };

    if (/^(?:style|svg|option|Skeleton|Toast|Toaster)$/.test(name) || /\bsr-only\b/.test(cls)) return skipTo(el().end);
    if (tag.attrs.has('v-for') && !INPUT.test(name)) {
      if (/option/i.test(name)) return skipTo(el().end);
      return emit('list');
    }
    if (HIDDEN_TAG.test(name)) {
      // With a trigger inside, only the …Content part is hidden, and that is a tag of its own.
      if (!/Trigger\b/.test(content())) out.hide(pos, el().end);
      return;
    }
    if (/^(?:label|Label|FormLabel|InputLabel)$/.test(name)) {
      const label = text().label;
      if (label) {
        caption = { label, until: el().end + 300 };
        if (toggleWaiting && pos - toggleWaiting.end < 200) {
          out.add('text', pos, label); // joined with the toggle in labelToggles
          caption = undefined;
        }
      }
      toggleWaiting = undefined;
      return;
    }
    if (/(?:^|[a-z])(?:Field|FieldShell|FormItem|FormControl|FormGroup)$/.test(name) && !INPUT.test(name)) {
      const label = attrText(c, tag, ['label', 'title']);
      if (tag.self && label) return emit('input', label);
      if (label) caption = { label, until: el().end };
      return;
    }

    if (name === 'input') {
      const type = attrCode(c, tag, 'type').replace(/["'\s]/g, '');
      if (type === 'hidden') return;
      if (type === 'checkbox' || type === 'radio') return toggle();
      if (type === 'submit' || type === 'button') return emit('button', attrText(c, tag, ['value']));
      return emit('input', takeCaption(pos) ?? attrText(c, tag, ['placeholder']));
    }
    if (name === 'textarea' || name === 'select') return emit('input', takeCaption(pos) ?? attrText(c, tag, ['placeholder']));
    if (INPUT.test(name)) {
      let label = attrText(c, tag, INPUT_ARGS.slice(0, 4)) ?? takeCaption(pos) ?? attrText(c, tag, INPUT_ARGS);
      if (!label) label = plain(/<(?:Select|\w+\.)Value\s[^<>]{0,200}?placeholder="([^"]{1,200})"/.exec(c.code.slice(tag.end, el().inner))?.[1]);
      caption = undefined;
      return emit('input', label);
    }

    if (TOGGLE.test(name)) return /<Route\b/.test(content()) ? undefined : toggle();
    if (/\btablist\b/.test(attrCode(c, tag, 'role')) || TAB_LIST.test(name)) return emit('tabs');
    if (name === 'Tabs') return /<(?:TabsList|TabList|Tabs\.List)\b/.test(content()) ? undefined : emit('tabs');
    if (MAP.test(name) || (name === 'Map' && hasAttr(tag, ['center', 'zoom', 'initialViewState', 'mapStyle', 'defaultCenter']))) return emit('map');
    // <BarChart className="size-4" /> is an icon.
    if (CHART.test(name) || /^(?:Line|Bar|Pie|Doughnut|Radar)$/.test(name)) {
      if (hasAttr(tag, ['data', 'series', 'chartData', 'options', 'option']) || (/\w{5}Chart$/.test(name) && !hasAttr(tag, ['className', 'size']))) emit('chart');
      return;
    }
    if (REPEATER.test(name)) {
      out.add('list', pos);
      return;
    }
    if (TABLE.test(name)) return emit('list');
    if (IMAGE.test(name)) {
      const small = ['width', 'height', 'size'].some((n) => { const v = parseInt(attrCode(c, tag, n).replace(/["'\s]/g, ''), 10); return v > 0 && v <= 32; });
      if (!small && !/(?:^|\s)(?:size|w|h)-[1-8](?:\s|$)/.test(cls) && !/icon/i.test(attrCode(c, tag, 'style'))) out.add('image', pos);
      return;
    }

    if (BUTTON.test(name) || name === 'button' || PRESSABLE.test(name) || (/^(?:a|Link|NavLink|NuxtLink|RouterLink)$/.test(name) && /\b(?:btn|button)\b|buttonVariants/.test(cls))) {
      if (PRESSABLE.test(name)) {
        if (isCard(content())) return;
        // React Native has no checkbox: apps build one from an icon and a text.
        if (/['"](?:[\w-]*check-?(?:box|square)[\w-]*|radio-button[\w-]*)['"]/i.test(c.code.slice(tag.end, el().inner))) return emit('toggle', text().label);
      }
      const own = attrText(c, tag, LABEL_ARGS);
      const inner = own ? undefined : text();
      const label = own ?? inner?.label;
      // No text at all means an icon button, which would only be noise.
      if (label || inner?.dynamic || (!ICON_BUTTON.test(name) && !PRESSABLE.test(name) && hasAttr(tag, LABEL_ARGS.filter((a) => a !== 'title' || tag.self)))) emit('button', label);
      else skipTo(el().end);
      return;
    }

    if (name === 'h1' || name === 'h2') {
      const { label, dynamic } = text(true);
      if (label || (name === 'h1' && dynamic)) emit('title', label);
      return;
    }
    if (HEADER.test(name) || BLOCK.test(name) || /^(?:PageTitle|Title)$/.test(name)) {
      if (NOT_A_PAGE_HEADER.test(name)) return;
      const kind = BLOCK.test(name) ? 'text' : 'title';
      const own = attrText(c, tag, ['title', 'heading', 'headerTitle', 'label', 'text']);
      if (own) out.add(kind, pos, own); // no skip: buttons are often passed in as attributes or children
      else if (/Title$|Heading$/.test(name)) {
        const { label } = text(true);
        if (label) emit(kind, label);
      } else if (kind === 'title' && hasAttr(tag, ['title', 'heading'])) out.add('title', pos);
      return;
    }
    if (/^(?:Text|Typography|p|h3|h4|h5|h6|\w*Text)$/.test(name) || (/^(?:div|span)$/.test(name) && BIG_TEXT.test(cls))) {
      const style = attrCode(c, tag, 'style') + ' ' + cls;
      if (/error|invalid|destructive/i.test(style)) return skipTo(el().end);
      const label = text(true).label;
      if (!label) return;
      const big = BIG_TEXT.test(cls) || (/title|heading|header/i.test(style) && !/sub/i.test(style)) || /["']h[1-4]["']/.test(`"${attrCode(c, tag, 'variant')}"`);
      emit(big ? 'title' : 'text', label);
    }

    function toggle(): void {
      const label = attrText(c, tag, ['label', 'title']) ?? takeCaption(pos) ?? text().label;
      emit('toggle', label);
      toggleWaiting = label ? undefined : { end: el().end };
    }
  }
}

/** A pressable around a whole card or form is not a button. */
const isCard = (inner: string) =>
  (inner.match(/<(?:\w+\.)?Text\b/g)?.length ?? 0) > 2 || /<(?:\w*Input|\w*Button|Touchable\w*|Pressable|FlatList|ScrollView)\b/.test(inner);

// ---------- Flutter, SwiftUI, Jetpack Compose ----------

interface Call {
  name: string;
  /** `Image.asset(…)` -> asset */
  method?: string;
  pos: number;
  named: Map<string, Range>;
  positional: Range[];
  /** Blocks after the call: `Button(…) { … } label: { … }` */
  blocks: Range[];
  end: number;
}

function callAt(c: Cleaned, lang: Lang, pos: number, name: string, method: string | undefined, open: number): Call {
  const call: Call = { name, method, pos, named: new Map(), positional: [], blocks: [], end: open };
  const { mask } = c;
  if (mask[open] === '(') {
    const win = mask.slice(open, open + WINDOW);
    for (const a of callArgs(win, 0)) {
      const key = (lang === 'jvm' ? /^\s*(\w+)\s*=(?!=)/ : /^\s*(\w+)\s*:/).exec(win.slice(a.start, Math.min(a.end, a.start + 200)));
      if (key) call.named.set(key[1], [open + a.start + key[0].length, open + a.end]);
      else call.positional.push([open + a.start, open + a.end]);
    }
    call.end = open + matchBracket(win, 0);
  }
  if (lang === 'dart') return call;
  for (let first = true; ; first = false) {
    const next = (first ? /^\s*\{/ : /^\s*\w+:\s*\{/).exec(mask.slice(call.end, call.end + 80));
    if (!next) return call;
    const brace = call.end + next[0].length - 1;
    call.end = closeOf(mask, brace);
    call.blocks.push([brace, call.end]);
  }
}

/** First Text(…) in a range. `dynamic`: there is one, but it shows a variable. */
function firstText(c: Cleaned, ranges: (Range | undefined)[]): { label?: string; dynamic: boolean } {
  let dynamic = false;
  for (const r of ranges) {
    if (!r) continue;
    for (const m of matches(/\b(?:AutoSize|Custom|App)?Text\s*\(/g, c.mask.slice(r[0], r[1]))) {
      const open = r[0] + m.index + m[0].length - 1;
      const label = textArg(c, open);
      if (label && !BUSY.test(label)) return { label, dynamic };
      dynamic = true;
    }
  }
  return { dynamic };
}

/** The string of `Text('x', …)` or `Text(text = "x", …)`. */
function textArg(c: Cleaned, open: number): string | undefined {
  const win = c.mask.slice(open, open + 3000);
  for (const a of callArgs(win, 0)) {
    const key = /^\s*(\w+)\s*[:=](?!=)/.exec(win.slice(a.start, a.end));
    if (key && !/^(?:text|data|verbatim)$/.test(key[1])) continue;
    return literal(c, open + a.start + (key?.[0].length ?? 0), open + a.end);
  }
  return undefined;
}

const HIDDEN_CALL = /^(?:\w*(?:Dialog|SnackBar|Snackbar|BottomSheet|ActionSheet|PopupMenuItem|DropdownMenuItem|DropdownMenu|Tooltip)|show\w*(?:Dialog|Sheet|Popup|Menu|SnackBar)|sheet|alert|confirmationDialog|fullScreenCover|popover|contextMenu)$/;
const FLUTTER_IMAGE = /^(?:Image|SvgPicture|CachedNetworkImage|FadeInImage|Lottie|AsyncImage|KFImage|WebImage)$/;
/** Named constructors that make a widget. `ElevatedButton.styleFrom(…)` and the like do not. */
const WIDGET_METHOD = /^(?:builder|separated|count|extent|custom|icon|tonal|tonalIcon|filled|outlined|adaptive|asset|network|file|memory|primary|secondary|large|small|rich|search|borderless|tinted|text)$/;
const BIG_STYLE = /headline|display(?:Large|Medium|Small|\d)|titleLarge|largeTitle|\.title\d?\b|heading|\bh[1-4]\b/i;
const FORM_PARTS = /\b\w*(?:TextField|TextFormField|Input|InputField|Button|ListView|GridView)\s*[(.]/;

function callStyle(c: Cleaned, lang: Lang, out: Collector): void {
  const { mask } = c;
  const re = /\b(?:(_?[A-Z]\w*)(?:\.(\w+))?|(show\w{1,40}|_?build\w{1,40}|items|itemsIndexed))\s*(?=[({])/g;
  /** Parts that were reported already. */
  const done: Range[] = [];
  const modifier = /\.(sheet|alert|confirmationDialog|fullScreenCover|popover|contextMenu|navigationTitle|navigationBarTitle|searchable|map)\s*(?=[({])/g;
  for (const m of matches(modifier, mask)) onModifier(m[1], m.index, m.index + m[0].length);
  for (const m of matches(re, mask)) {
    const pos = m.index;
    if (done.some(([a, b]) => a <= pos && pos < b)) continue;
    if (/\b(?:class|struct|fun|func|enum|extends|new)\s+$/.test(mask.slice(Math.max(0, pos - 12), pos))) continue;
    const open = pos + m[0].length;
    if (mask[open] === '{' && lang !== 'swift' && !/^(?:Lazy|Chart)/.test(m[1] ?? '')) continue;
    const call = callAt(c, lang, pos, (m[1] ?? m[3]).replace(/^_/, ''), m[2], open);
    const end = widget(call, open);
    if (end !== undefined) re.lastIndex = Math.max(end, re.lastIndex);
  }

  function onModifier(name: string, pos: number, open: number): void {
    if (name === 'map') {
      if (lang !== 'dart') return;
      const end = closeOf(mask, open);
      // Rows made from data. `.map((e) => User.fromJson(e))` is no UI.
      if (/\b(?:Text|Container|Padding|Column|Row|\w+(?:Card|Tile|Item|Row|Widget))\s*\(/.test(mask.slice(open, end)) && !/DropdownMenuItem|Marker\(/.test(mask.slice(open, end))) {
        out.add('list', pos);
        done.push([open, end]);
      }
      return;
    }
    if (lang !== 'swift') return;
    const call = callAt(c, lang, pos, name, undefined, open);
    // The title is written after the content but shown above it: give it the position of the body.
    const top = Math.max(mask.lastIndexOf('some View', pos), 0);
    if (/Title$/.test(name)) out.add('title', top, call.positional[0] && textOf(call.positional[0]));
    else if (name === 'searchable') out.add('input', top, call.named.has('prompt') ? textOf(call.named.get('prompt')!) : 'Search');
    else out.hide(pos, call.end);
  }

  /** A string, or a Text(…) with one. */
  function textOf(r: Range): string | undefined {
    return literal(c, r[0], r[1]) ?? firstText(c, [r]).label;
  }
  function argText(call: Call, names: string[]): string | undefined {
    for (const n of names) {
      const r = call.named.get(n);
      const text = r && textOf(r);
      if (text) return text;
    }
    return undefined;
  }

  /** Report the widget. Returns where to go on when its inside must not be reported again. */
  function widget(call: Call, open: number): number | undefined {
    const { name, method, pos, end } = call;
    // `const AppButton({required this.label})` declares a widget.
    if (lang === 'dart' && /^\(\s*(?:\{|\[|this\.|super\.|Key\b)/.test(mask.slice(open, open + 80))) return end;
    if (method && !WIDGET_METHOD.test(method)) return undefined;
    const all: Range = [open, end];
    const first = call.positional[0] && literal(c, ...call.positional[0]);
    const emit = (kind: Kind, label?: string) => {
      out.add(kind, pos, label);
      return end;
    };

    if (HIDDEN_CALL.test(name)) {
      out.hide(pos, end);
      return undefined;
    }
    if (/^(?:_?build)/.test(name)) {
      // Own helper methods: _buildTextField('Email', …). Only useful when the text is right there.
      const label = argText(call, [...INPUT_ARGS, 'text']) ?? first;
      if (!label) return undefined;
      if (INPUT.test(name) || /Field$/.test(name)) return emit('input', label);
      if (BUTTON.test(name)) return emit('button', label);
      if (/Title|Header/.test(name)) return emit(/Section|Sub/.test(name) ? 'text' : 'title', label);
      return undefined;
    }
    if (name === 'items' || name === 'itemsIndexed') return lang === 'jvm' && call.blocks.length ? emit('list') : undefined;

    if (/^(?:Picker)$/.test(name) && lang === 'swift') {
      return emit(/^\s*\.pickerStyle\(\s*\.segmented|^\s*\.pickerStyle\(\s*Segmented/.test(mask.slice(end, end + 200)) ? 'tabs' : 'input', undefined);
    }
    if (INPUT.test(name) && !/^(?:Image|Color|File)/.test(name)) {
      const label = argText(call, INPUT_ARGS) ?? first ?? decorationText(all);
      return emit('input', label);
    }
    if (/^(?:TabBar|TabRow|ScrollableTabRow|PrimaryTabRow|SecondaryTabRow|SegmentedButton|ToggleButtons|CupertinoSlidingSegmentedControl|BottomNavigationBar|CupertinoTabBar|BottomNavigation)$/.test(name) || (name === 'NavigationBar' && lang !== 'swift')) {
      return emit('tabs');
    }
    if (name === 'TabView' && lang === 'swift') {
      out.add('tabs', pos);
      return undefined;
    }
    if (TOGGLE.test(name)) return emit('toggle', argText(call, ['title', 'label', 'text']) ?? first ?? (lang === 'swift' ? firstText(c, call.blocks).label : undefined));
    if (MAP.test(name) || (name === 'Map' && lang === 'swift')) return emit('map');
    if (CHART.test(name)) return emit('chart');
    if (FLUTTER_IMAGE.test(name)) {
      const source = c.code.slice(open, Math.min(end, open + 300));
      const size = ['width', 'height'].some((n) => { const r = call.named.get(n); return r !== undefined && parseFloat(mask.slice(r[0], r[1])) <= 32; });
      if (!size && !/systemName:|icons?[/_.]|_icon|ic_/i.test(source)) out.add('image', pos);
      return end;
    }

    if (/^(?:ListView|GridView|SliverList|SliverGrid|ReorderableListView|AnimatedList|PagedListView)$/.test(name) && lang === 'dart') {
      const row = call.named.get('itemBuilder');
      if (!method && !row && !/^Sliver/.test(name)) return undefined; // ListView(children: […]) is a scrolling page
      out.add('list', pos);
      // "index == 0": the page itself is built as list rows, so its pieces do count.
      return /\bindex\s*==\s*0\b/.test(mask.slice(open, end)) ? undefined : end;
    }
    if (lang === 'swift' && /^(?:List|ForEach|Table)$/.test(name)) {
      if (name === 'List' && !call.positional.length && !/\bForEach\b/.test(mask.slice(open, end))) return undefined; // static rows
      return emit('list');
    }

    if (BUTTON.test(name) || name === 'NavigationLink') {
      if (/^(?:Popup|Menu)/.test(name)) return end;
      // The action may open a dialog with texts of its own, so look at the visible part only.
      const shown = lang === 'swift'
        ? [call.named.get('label'), call.blocks[call.blocks.length - 1]]
        : [call.named.get('child'), call.named.get('label'), call.named.get('content'), ...call.blocks];
      const inner = firstText(c, shown);
      const label = argText(call, LABEL_ARGS) ?? first ?? inner.label;
      const dynamic = inner.dynamic || LABEL_ARGS.some((a) => call.named.has(a));
      return label || (dynamic && !ICON_BUTTON.test(name)) ? emit('button', label) : end;
    }
    if (/^(?:GestureDetector|InkWell|Bounceable|CupertinoContextMenu)$/.test(name)) {
      const child = call.named.get('child');
      if (!child || !call.named.has('onTap')) return undefined;
      const inner = mask.slice(child[0], child[1]);
      if ((inner.match(/\bText\s*\(/g)?.length ?? 0) !== 1 || FORM_PARTS.test(inner)) return undefined;
      const { label } = firstText(c, [child]);
      return label ? emit('button', label) : undefined;
    }

    if (HEADER.test(name) && !NOT_A_PAGE_HEADER.test(name)) {
      const kind = /Section|Card/.test(name) ? 'text' : 'title';
      const at = call.named.get('title') ?? call.named.get('middle') ?? call.named.get('text');
      const label = (at && textOf(at)) ?? first;
      if (!at && !label) return undefined;
      if (label || kind === 'title') out.add(kind, pos, label);
      if (at) done.push(at); // the rest (actions, a tab bar) is still looked at
      return undefined;
    }
    if (/^(?:Text|AutoSizeText|SelectableText|CustomText|AppText|GradientText)$/.test(name)) {
      const label = textArg(c, open);
      if (!label) return end;
      const style = mask.slice(open, end) + (lang === 'swift' ? (/^(?:\s*\.\w+\([^()\n]{0,120}(?:\([^()\n]{0,60}\))?[^()\n]{0,40}\)){1,8}/.exec(mask.slice(end, end + 500))?.[0] ?? '') : '');
      const size = Number(/(?:fontSize\s*[:=]\s*|\bsize:\s*)(\d{1,3})/.exec(style)?.[1] ?? 0);
      if (/\bcolor\w*\s*[:=][^,)]{0,60}\berror\b/i.test(style)) return end;
      return emit(size >= 22 || BIG_STYLE.test(style) ? 'title' : 'text', label);
    }
    if (BLOCK.test(name)) {
      const label = argText(call, ['title', 'label', 'text', 'heading']);
      if (!label) return undefined;
      const isSwitch = [...call.named.keys()].some((k) => /switch|toggle/i.test(k));
      return emit(isSwitch ? 'toggle' : 'text', label);
    }
    return undefined;
  }

  /** InputDecoration(labelText: 'Email', hintText: …), wherever it is in the arguments. */
  function decorationText([a, b]: Range): string | undefined {
    const win = mask.slice(a, b);
    for (const key of [/\blabelText\s*:/g, /\bhintText\s*:/g, /\bhint\s*:/g]) {
      for (const m of matches(key, win)) {
        const from = a + m.index + m[0].length;
        // The value ends at the first comma or bracket outside a string.
        const stop = from + mask.slice(from, from + 400).search(/[,)]/);
        const text = stop > from ? literal(c, from, stop) : undefined;
        if (text) return text;
      }
    }
    return undefined;
  }
}

function* matches(re: RegExp, s: string): Generator<RegExpExecArray> {
  re.lastIndex = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    yield m;
    if (m[0] === '') re.lastIndex++;
  }
}
