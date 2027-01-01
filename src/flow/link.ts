// Facts of all files -> the flow graph: screens, endpoints, tables and what connects them.
import type { AiLink, Column, FlowEdge, FlowGraph, FlowNode, FlowOp, WireItem } from '../shared/flow';
import type { FileFacts, Ref, Unit } from './extract';
import { assignGroups, humanize } from './groups';
import { assignTableGroups } from './tableGroups';
import { Mounts } from './mounts';
import { bestRoute, parseUrl, pathString, sharedHost } from './paths';
import { Resolver, type Project } from './resolve';
import { SHARE_FROM, Sight } from './sight';

/** Safety net for tangled code bases: how many functions one screen or endpoint may lead to. */
const MAX_UNITS = 2500;
/** A method name in more files than this says nothing about which one is meant: load, save, build. */
const MANY = 3;
/** Pieces kept per screen preview, and columns per table. */
const MAX_WIRE = 10;
const MAX_COLUMNS = 60;
/** With fewer routes than one per this many calls, the backend is not here. A frontend often has one or two of its own. */
const CALLS_PER_ROUTE = 10;
/** An API with more endpoints than this is put into boxes by topic, not into one named after its host. */
const ONE_HOST = 8;

type Fact<K extends 'calls' | 'stores' | 'navs'> = FileFacts[K][number];

interface Reached {
  calls: { file: string; fact: Fact<'calls'> }[];
  stores: { file: string; fact: Fact<'stores'> }[];
  navs: { file: string; fact: Fact<'navs'> }[];
  models: { file: string; table: { name: string; engine: string }; op: FlowOp; line: number }[];
  files: Set<string>;
}

interface Route {
  method: string;
  segments: string[];
  node: FlowNode;
}

interface RouteIndex {
  /** By the last fixed segment: "boats" for /boats/:id. */
  byLast: Map<string, Route[]>;
  /** Routes that end with a parameter, by number of segments: "/users/me" may be served by "/users/:id". */
  byParam: Map<number, Route[]>;
}

/** What a piece of code leads to in one file it can see. */
interface Hit {
  file: string;
  /** Functions it names. */
  names: string[];
  /** It creates a class of this file, so constructor, initState and the like run too. */
  makes: boolean;
}

/**
 * What was already followed in one trace. Coming to the same name in the same file again, from wherever, leads to
 * nothing new. Without this, a project where every file sees every other takes "screens x functions x files" steps.
 */
class Followed {
  /** File -> names followed from there. */
  readonly from = new Map<string, Set<string>>();
  /** Name -> shared lists of files (see Sight) that were searched for it. */
  readonly lists = new Map<string, Set<ReadonlyMap<string, number>>>();
  /** Name -> files that have it and were not reached yet. */
  readonly left = new Map<string, Set<string>>();
}

export function buildGraph(project: Project): FlowGraph {
  return new Linker(project).run();
}

class Linker {
  private readonly resolver: Resolver;
  private readonly nodes = new Map<string, FlowNode>();
  private readonly edges = new Map<string, FlowEdge>();
  private readonly owners = new Map<string, Set<string>>();
  /** Class name -> files declaring it, and class name -> files extending / implementing it. */
  private readonly classFiles = new Map<string, string[]>();
  private readonly subclassFiles = new Map<string, string[]>();
  /** ORM class or variable -> the tables declared under that name. Two folders may use one name for two things. */
  private readonly models = new Map<string, { file: string; name: string; engine: string }[]>();
  /** Prisma model -> table, when the schema gives the table another name (@@map). */
  private readonly prismaTables = new Map<string, string>();
  /** Constant name -> value, or null when files disagree. */
  private readonly constants = new Map<string, string | null>();
  private readonly screens = new Map<string, FlowNode>(); // by file
  /** Route file that only hands on a screen -> the file with that screen. */
  private readonly bodies = new Map<string, string>();
  /** Helper function -> the tables it opens by parameter, with the file it lives in. */
  private readonly tableHelpers = new Map<string, { file: string; index: number; store: Fact<'stores'> }[]>();
  private readonly unitIndex = new Map<string, Map<string, Unit[]>>();
  /** Function name -> files that have one. */
  private readonly unitFiles = new Map<string, string[]>();

  // Every screen walks through the same shared code, so these are worked out only once.
  private readonly sightCache = new Map<string, Sight>();
  /** By the list itself: files behind one barrel share it. */
  private readonly placeCache = new Map<readonly string[], Map<string, number>>();
  /** Identifiers of a function -> those that name a function somewhere. Most are variables and lead nowhere. */
  private readonly knownCache = new Map<readonly string[], { ids: string[]; size: number }>();
  /** Files by name, as a set. */
  private readonly memberCache = new Map<readonly string[], Set<string>>();
  private readonly implCache = new Map<readonly string[], string[]>();
  private readonly barrelCache = new Map<string, string[]>();
  private readonly modelCache = new Map<string, { name: string; engine: string } | undefined>();
  private readonly installedCache = new Map<string, boolean>();
  private readonly helperCache = new Map<string, FileFacts['named']>();
  private readonly namedCache = new Map<string, Set<string>>();
  /** Class names in lower case -> as written. */
  private readonly classByWord = new Map<string, string[]>();
  private readonly packageCache = new Map<string, { dir: string; text: string }>();

  constructor(private readonly project: Project) {
    this.resolver = new Resolver(project);
    for (const [key, f] of project.files) {
      for (const store of f.stores) {
        if (!store.param) continue;
        const list = this.tableHelpers.get(store.param.unit) ?? [];
        list.push({ file: key, index: store.param.index, store });
        this.tableHelpers.set(store.param.unit, list);
      }
      for (const c of f.classes) push(this.classFiles, c, key);
      for (const s of f.supers) push(this.subclassFiles, s, key);
      for (const t of f.tables) {
        if (!t.model) continue;
        // Prisma models are used as prisma.user, which `stores` has. The bare name is only a type.
        if (f.lang === 'prisma') this.prismaTables.set(`${key.split('/')[0]}/${t.model}`, t.name);
        else this.models.set(t.model, [...(this.models.get(t.model) ?? []), { file: key, name: t.name, engine: t.engine }]);
      }
      for (const [name, value] of Object.entries(f.constants)) {
        const prev = this.constants.get(name);
        this.constants.set(name, prev === undefined || prev === value ? value : null);
      }
      const index = new Map<string, Unit[]>();
      for (const u of f.units) {
        for (const name of [u.name, ...(u.also ?? [])]) {
          const list = index.get(name);
          if (list) list.push(u);
          else {
            index.set(name, [u]);
            push(this.unitFiles, name, key);
          }
        }
      }
      this.unitIndex.set(key, index);
    }
  }

  run(): FlowGraph {
    this.findScreens();
    const endpoints = this.findEndpoints();
    for (const [key, f] of this.project.files) {
      for (const t of f.tables) this.table(t.name, t.engine, key, t.line);
    }

    for (const e of endpoints) {
      const reached = this.trace(e.file, e.seed, e.range);
      this.own(e.node.id, reached.files);
      if (e.trigger) this.edge(e.node.id, this.table(e.trigger, 'Firestore', e.file, e.node.line).id, 'data', 'read', e.file, e.node.line, 'runs when a document changes');
      this.linkData(e.node.id, reached);
    }

    const routes = endpoints.map((e) => ({ method: e.method, segments: e.segments, node: e.node, callable: e.callable }));
    const index = this.indexRoutes(routes.filter((r) => !r.callable && r.node.kind === 'endpoint'));
    this.api = this.findApi(endpoints.length);
    const byName = new Map(routes.filter((r) => r.callable).map((r) => [r.node.label, r.node]));
    const navIndex = this.indexNavigation();
    // Many screens share a call or a link. Where it leads is the same for all of them.
    const callTargets = new Map<Fact<'calls'>, FlowNode | undefined>();
    const navTargets = new Map<Fact<'navs'>, FlowNode | undefined>();

    for (const [file, node] of this.screens) {
      const reached = this.trace(file, null);
      this.own(node.id, reached.files);
      this.linkData(node.id, reached);
      for (const { file: at, fact } of reached.calls) {
        const target = remember(callTargets, fact, () => this.callTarget(at, fact, index, byName));
        if (!target) continue;
        // The call may not say how it is sent (a helper hides it), but the route does.
        const method = fact.method === 'ANY' && target.method ? target.method : fact.method;
        this.edge(node.id, target.id, 'call', /^(POST|PUT|PATCH|DELETE|CALL)$/.test(method) ? 'write' : 'read', at, fact.line);
      }
      for (const { file: at, fact } of reached.navs) {
        const target = remember(navTargets, fact, () => this.navTarget(at, fact.target, navIndex));
        if (target && target !== node) this.edge(node.id, target.id, 'nav', 'read', at, fact.line);
      }
    }

    for (const [file, node] of this.screens) {
      node.wire = this.wireOf(file);
      node.device = this.isPhone(file) ? 'phone' : 'browser';
    }
    this.addColumns();

    const nodes = [...this.nodes.values()];
    const edges = [...this.edges.values()];
    this.groupApi(nodes);
    assignGroups(nodes);
    assignTableGroups(nodes, edges);
    const ownerIds = nodes.map((n) => n.id);
    const position = new Map(ownerIds.map((id, i) => [id, i]));
    const owners: Record<string, number[]> = {};
    for (const [file, ids] of this.owners) owners[file] = [...ids].map((id) => position.get(id)!);
    return { roots: [], nodes, edges, owners, ownerIds, fileCount: this.project.files.size, ...(nodes.some((n) => n.kind === 'api') ? { api: this.api } : {}) };
  }

  // ---------- nodes ----------

  private node(n: Omit<FlowNode, 'group'> & { group?: string }): FlowNode {
    const existing = this.nodes.get(n.id);
    if (existing) return existing;
    const node = { ...n, group: n.group ?? '' };
    this.nodes.set(n.id, node);
    return node;
  }

  private table(name: string, engine: string, file: string, line: number): FlowNode {
    // SQL and ORM names of one table meet here: "SQL" is only the generic label for both.
    const id = `db:${name.toLowerCase()}`;
    const node = this.node({ id, lane: 'db', kind: 'table', label: name, sub: engine, file, line }); // boxes: tableGroups.ts
    return node;
  }

  private edge(from: string, to: string, kind: FlowEdge['kind'], op: FlowOp, file: string, line: number, why?: string): void {
    const id = `${from}\n${to}\n${kind}`;
    const prev = this.edges.get(id);
    if (!prev) this.edges.set(id, { from, to, kind, op, source: 'code', file, line, why });
    else if (prev.op !== op) prev.op = 'both';
  }

  private own(id: string, files: Set<string>): void {
    for (const f of files) {
      const set = this.owners.get(f);
      if (set) set.add(id);
      else this.owners.set(f, new Set([id]));
    }
  }

  private findScreens(): void {
    const add = (file: string, label: string, line = 1, route = '') => {
      if (this.screens.has(file)) return;
      const rel = file.slice(file.indexOf('/') + 1);
      const body = this.bodyOf(file);
      if (body) this.bodies.set(file, body);
      // The card stands for the code one works on, not for the one line that hands it on.
      this.screens.set(file, this.node({ id: `fe:${file}`, lane: 'fe', kind: 'screen', label, sub: route || rel.split('/').pop()!, file: body ?? file, line }));
    };
    const byFolder: [string, string][] = [];

    // 1. Components a router names. The most reliable source, so it wins over folder names.
    const routed = new Map<string, number>(); // root -> count
    for (const [key, f] of this.project.files) {
      if (f.lang !== 'js') continue;
      for (const def of f.navDefs) {
        const target = this.routedFile(key, def.components);
        if (!target || target.file === key) continue;
        const route = def.path ? this.text(def.key, f) : undefined;
        add(target.file, humanize(target.name), 1, route?.startsWith('/') ? route : route ? '/' + route : '');
        const root = key.split('/')[0];
        routed.set(root, (routed.get(root) ?? 0) + 1);
      }
    }

    for (const [key, f] of this.project.files) {
      const rel = this.inPackage(key);
      const base = rel.split('/').pop()!.replace(/\.\w+$/, '');
      if (f.lang === 'js') {
        // 2. File-based routing: Next.js app/ and pages/, SvelteKit, Nuxt.
        const app = /(?:^|\/)(?:app|routes)\/((?:.*\/)?)(?:\+?page)\.(?:[jt]sx?|svelte)$/.exec(rel);
        const pages = /(?:^|\/)pages\/(?!api\/)(.*)\.(?:[jt]sx?|vue)$/.exec(rel);
        // Hooks and helpers live next to the pages: login/useLogin.ts draws nothing.
        const draws = !/\.ts$/.test(rel) && (f.hasDefault || !/\.js$/.test(rel));
        const isNextPages = pages && draws && /(?:^|\/)(?:src\/)?pages\//.test(rel) && !/^_/.test(base);
        let byPlace: string | undefined;
        const route = app ? app[1] : isNextPages ? pages[1].replace(/(?:^|\/)index$/, '') : undefined;
        if (route !== undefined) {
          const segs = route.split('/').filter((s) => s && !/^[(@]/.test(s));
          const name = [...segs].reverse().find((s) => !/^[[:]/.test(s));
          const detail = segs.length > 0 && /^[[:]/.test(segs[segs.length - 1]);
          if (app || !(routed.get(key.split('/')[0]) ?? 0)) add(key, name ? humanize(name) + (detail ? ' detail' : '') : 'Home', 1, '/' + segs.join('/'));
        } else if ((byPlace = this.fileRoute(key, rel, f)) !== undefined) {
          const segs = byPlace.split('/').filter(Boolean);
          const name = [...segs].reverse().find((s) => !/^[[$:]/.test(s));
          add(key, name ? humanize(name) + (/^[[$:]/.test(segs.at(-1)!) ? ' detail' : '') : 'Home', 1, '/' + segs.join('/'));
        } else if (!(routed.get(key.split('/')[0]) ?? 0) && /(?:^|\/)(screens|views)\//.test(rel) && /^[A-Z]/.test(base) && /\.(jsx|tsx|js|vue)$/.test(rel)) {
          // 3. No router found: trust the folder name.
          byFolder.push([key, humanize(base)]);
        }
      } else if (f.screenClasses.length && !/(?:^|\/)(widgets?|components?|common|shared)\//.test(rel)) {
        add(key, humanize(f.screenClasses[0].name), f.screenClasses[0].line);
      }
    }

    const shown = new Set(this.bodies.values());
    for (const [key, label] of byFolder) if (!shown.has(key)) add(key, label);

    // 4. An app without a router is one screen. Only where nothing else was found, or App would be drawn on top of its pages.
    const withScreens = new Set([...this.screens.keys()].map((k) => this.packageOf(k).dir));
    for (const [key, f] of this.project.files) {
      if (f.lang !== 'js' || !/\/App\.(?:[jt]sx?|vue|svelte)$/.test(key)) continue;
      const { dir, text } = this.packageOf(key);
      if (withScreens.has(dir) || !/"(?:react|react-native|preact|vue|svelte|solid-js)"\s*:/.test(text)) continue;
      withScreens.add(dir); // the first one: src/App.tsx and an example's App.tsx are not two apps
      add(key, 'App');
    }
  }

  /** The file with the code of a page that only hands on the default export of another one. */
  private bodyOf(file: string): string | undefined {
    let at = file;
    for (let i = 0; i < 5; i++) {
      const from = this.project.files.get(at)!.defaultFrom;
      if (!from) break;
      const targets = this.resolver.resolve(at, from.spec);
      // `export { Login as default } from '@/screens'`: through the barrel to the file that has it.
      const next = (from.name && this.throughBarrels(targets).find((k) => this.unitIndex.get(k)!.has(from.name!))) || targets[0];
      if (!next || next === at || this.project.files.get(next)!.lang !== 'js') break;
      at = next;
    }
    return at === file ? undefined : at;
  }

  /** The route of a file that is a page by its place: Expo Router, Remix, React Router's framework mode, TanStack. */
  private fileRoute(key: string, rel: string, f: FileFacts): string | undefined {
    if (f.fileRoute !== undefined) {
      const segs = f.fileRoute.split('/').filter((s) => s && !/^[_(]/.test(s));
      return /\/__root\./.test(rel) || (f.fileRoute !== '/' && !segs.length) ? undefined : segs.join('/');
    }
    if (!f.hasDefault) return undefined; // layouts aside, a page always has one; a route that only sends data has none
    // The folder at the top, not any folder called "app": src/components/app/Logo.tsx is no page.
    const at = /^(?:(?:apps|packages)\/[^/]+\/)?(?:src\/)?app\/(.+)\.[jt]sx?$/.exec(rel)?.[1];
    if (!at) return undefined;
    const pkg = this.packageOf(key).text;
    if (/"expo-router"\s*:/.test(pkg)) {
      const segs = at.split('/');
      if (/^[_+]|\+api$/.test(segs.at(-1)!)) return undefined; // _layout, +not-found, users+api
      return segs.filter((s) => !/^\(/.test(s)).join('/').replace(/(?:^|\/)index$/, '');
    }
    if (at.startsWith('routes/') && /"@(?:remix-run|react-router)\/(?:dev|react|node)"\s*:/.test(pkg)) {
      // Flat files: books.$id.tsx is /books/:id, and a leading underscore groups pages without a place in the URL.
      const segs = at.slice(7).replace(/\/(?:route|index)$/, '').split(/[./]/);
      return segs.filter((s) => !s.startsWith('_') && s !== 'index').map((s) => s.replace(/_$/, '')).join('/');
    }
    return undefined;
  }

  /** Path from the nearest package.json, or from the root. A project may itself be in a folder called "app" or "pages". */
  private inPackage(file: string): string {
    return file.slice(this.packageOf(file).dir.length || file.indexOf('/') + 1);
  }

  /** The nearest package.json above a file. */
  private packageOf(file: string): { dir: string; text: string } {
    return remember(this.packageCache, file.slice(0, file.lastIndexOf('/') + 1), (folder) => {
      for (let dir = folder; dir; dir = dir.slice(0, dir.lastIndexOf('/', dir.length - 2) + 1)) {
        const text = this.project.manifests.get(`${dir}package.json`);
        if (text !== undefined) return { dir, text };
      }
      return { dir: '', text: '' };
    });
  }

  /** `<Guard><Layout><Boats/></Layout></Guard>`: the innermost component we have a file for. */
  private routedFile(file: string, components: string[]): { file: string; name: string } | undefined {
    const f = this.project.files.get(file)!;
    for (const name of [...components].reverse()) {
      if (name === 'Navigate' || /(Guard|Provider|Layout|Wrapper|ProtectedRoute|PrivateRoute|Suspense|Navigator|Tabs)$/.test(name)) continue;
      const spec = f.bindings[name];
      const target = spec && this.throughBarrels(this.resolver.resolve(file, spec)).find((k) => this.unitIndex.get(k)?.has(name) || !/\/index\.\w+$/.test(k));
      if (target) return { file: target, name };
    }
    return undefined;
  }

  private findEndpoints() {
    const mounts = new Mounts(this.project, this.resolver);

    const out: {
      node: FlowNode; file: string; method: string; segments: string[]; callable: boolean;
      seed: string[]; range?: { start: number; end: number }; trigger?: string;
    }[] = [];
    const add = (file: string, r: FileFacts['routes'][number], path: string) => {
      const segments = r.kind === 'http' ? parseUrl(path).segments : [];
      const label = r.kind === 'http' ? pathString(segments.map((s) => (s === '*' ? ':id' : s))) : path;
      const id = `be:${r.method} ${label}@${file.split('/')[0]}`;
      if (this.nodes.has(id)) return;
      const node = this.node({
        id, lane: 'be', kind: r.kind === 'job' ? 'job' : 'endpoint', label, method: r.kind === 'callable' ? 'CALL' : r.method,
        sub: file.slice(file.indexOf('/') + 1), file, line: r.line,
        group: r.kind === 'job' ? 'Background jobs' : r.kind === 'callable' ? 'Cloud functions' : undefined,
      });
      out.push({ node, file, method: r.method, segments, callable: r.kind === 'callable', seed: r.handler, range: { start: r.pos, end: r.end }, trigger: r.trigger });
    };

    for (const [key, f] of this.project.files) {
      for (const r of f.routes) add(key, r, r.kind === 'http' ? mounts.pathOf(key, r) : r.path);
      // Next.js route handlers.
      const rel = this.inPackage(key);
      const app = /(?:^|\/)app\/(.*)\/route\.[jt]s$/.exec(rel);
      const pages = /(?:^|\/)pages\/(api\/.*)\.[jt]s$/.exec(rel);
      if (app) {
        const path = app[1].split('/').filter((s) => !/^[(@]/.test(s)).join('/');
        for (const u of f.units) {
          if (/^(GET|POST|PUT|PATCH|DELETE)$/.test(u.name)) add(key, { pos: u.start, end: u.end, line: 1, method: u.name, path, handler: u.ids, kind: 'http' }, path);
        }
        for (const v of f.verbs ?? []) add(key, { pos: 0, end: 0, line: 1, method: v.method, path, handler: v.name ? [v.name] : [], kind: 'http' }, path);
      } else if (pages) {
        add(key, { pos: 0, end: Infinity, line: 1, method: 'ANY', path: '', handler: f.units.flatMap((u) => u.ids), kind: 'http' }, pages[1].replace(/\/index$/, ''));
      }
    }
    return out;
  }

  // ---------- tracing ----------

  /** Files visible from `file`: imports (through barrel files), its package, implementations of its interfaces. */
  private sight(file: string): Sight {
    return remember(this.sightCache, file, () => {
      const f = this.project.files.get(file)!;
      const lists = [this.resolver.siblings(file), ...f.imports.map((spec) => this.throughBarrels(this.resolver.resolve(file, spec)))];
      const out = new Sight(file);
      const index = (l: readonly string[]) => remember(this.placeCache, l, () => new Map(l.map((k, i) => [k, i])));
      for (const list of lists) out.add(list, index);
      // Clean architecture: the caller only imports the abstract repository; the code is in a subclass.
      if (f.lang !== 'go') lists.forEach((list) => (list.length >= SHARE_FROM ? out.addLoose(this.implementations(list), index) : out.add(this.implementations(list), index)));
      return out;
    });
  }

  private implementations(files: string[]): string[] {
    return remember(this.implCache, files, () => {
      const out = new Set<string>();
      for (const k of files) {
        for (const c of this.project.files.get(k)!.classes) for (const impl of this.subclassFiles.get(c) ?? []) if (!this.screens.has(impl)) out.add(impl);
      }
      return [...out];
    });
  }

  private throughBarrels(files: string[]): string[] {
    if (files.length === 1) return remember(this.barrelCache, files[0], () => this.unfold(files));
    return files.some((k) => this.project.files.get(k)!.reexports.length) ? this.unfold(files) : files;
  }

  private unfold(files: string[]): string[] {
    const out = new Set<string>();
    const visit = (k: string) => {
      if (out.has(k)) return;
      out.add(k);
      for (const spec of this.project.files.get(k)!.reexports) this.resolver.resolve(k, spec).forEach(visit);
    };
    files.forEach(visit);
    return [...out];
  }

  /** Files with a class that `file` names itself: `ItemService`, or a variable called after it, `_itemService`. */
  private namedClasses(file: string): Set<string> {
    return remember(this.namedCache, file, () => {
      if (!this.classByWord.size) for (const c of this.classFiles.keys()) remember(this.classByWord, c.toLowerCase(), () => []).push(c);
      const out = new Set<string>();
      for (const id of this.project.files.get(file)!.ids) {
        for (const c of this.classByWord.get(id.replace(/^_+/, '').replace(/(?<=.)Provider$/, '').toLowerCase()) ?? []) {
          this.classFiles.get(c)!.forEach((k) => out.add(k));
          this.subclassFiles.get(c)?.forEach((k) => out.add(k));
        }
      }
      return out;
    });
  }

  private known(ids: string[]): { ids: string[]; size: number } {
    return remember(this.knownCache, ids, () => {
      const all = new Set(ids);
      return { ids: [...all].filter((id) => this.unitFiles.has(id)), size: all.size };
    });
  }

  /**
   * Where code of `file` that mentions `ids` and creates `makes` leads to, in the order in which it sees the files.
   * Leaves out what this trace has been to before.
   */
  private hits(file: string, ids: string[], makes: Iterable<string>, done: { ids: Followed; makes: Followed }): Hit[] {
    const { lang } = this.project.files.get(file)!;
    let sight = this.sight(file);
    const byClass = lang === 'jvm' || lang === 'swift' || lang === 'php';
    if (byClass) {
      // No usable import paths: find the files by the class names mentioned. So here each function sees other files.
      const root = file.split('/')[0] + '/';
      sight = sight.copy();
      for (const id of ids) {
        for (const k of this.classFiles.get(id) ?? []) {
          if (!k.startsWith(root)) continue;
          sight.see(k);
          this.subclassFiles.get(id)?.forEach((sub) => sight.see(sub));
        }
      }
    }

    const found = new Map<string, Hit & { at: number }>();
    const reach = (k: string, at: number) => remember(found, k, () => ({ file: k, names: [], makes: false, at }));
    const follow = (names: Iterable<string>, all: Map<string, string[]>, done: Followed, methods: boolean, mark: (h: Hit, name: string) => void) => {
      const seen = remember(done.from, file, () => new Set());
      for (const name of names) {
        if (!byClass && seen.has(name)) continue;
        seen.add(name);
        const files = all.get(name);
        if (!files) continue;
        const reached = (k: string) => mark(reach(k, sight.at(k)!), name);
        // Through a barrel file, `service.load()` sees the `load` of every class of the app. Only a class this file
        // names can be meant.
        const named = methods && !byClass && lang !== 'go' && files.length > MANY ? this.namedClasses(file) : undefined;
        const meant = (k: string) => !named || named.has(k) || !sight.loose.has(k);
        // "build" may be in thousands of files of which this one sees twenty, or the other way round: take the shorter way.
        if (files.length < sight.own.size) {
          for (const k of files) if (sight.own.has(k) && meant(k)) reached(k);
        } else {
          const having = remember(this.memberCache, files, () => new Set(files));
          for (const k of sight.own.keys()) if (having.has(k) && meant(k)) reached(k);
        }
        if (!sight.shared.length) continue;
        const searched = remember(done.lists, name, () => new Set());
        const left = remember(done.left, name, () => new Set(files));
        // Those left out stay in `left`: another file on the way may name them.
        for (const k of named ?? []) {
          if (!left.has(k) || sight.at(k) === undefined) continue;
          left.delete(k);
          reached(k);
        }
        for (const { at } of sight.shared) {
          if (searched.has(at)) continue;
          searched.add(at);
          const [few, many] = at.size < left.size ? [at, left] : [left, at];
          for (const k of few.keys()) {
            if (!many.has(k) || (named && this.project.files.get(k)!.classes.length)) continue;
            left.delete(k);
            reached(k);
          }
        }
      }
    };
    follow(this.known(ids).ids, this.unitFiles, done.ids, true, (h, name) => {
      if (h.names.at(-1) !== name) h.names.push(name); // seen in two ways
    });
    follow(makes, this.classFiles, done.makes, false, (h) => (h.makes = true));
    return [...found.values()].sort((a, b) => a.at - b.at);
  }

  /**
   * Follow the code from a starting point, function by function: from the identifiers a function
   * mentions to the functions with that name in the files it can see. seed = null starts with a whole file.
   */
  private trace(start: string, seed: string[] | null, range?: { start: number; end: number }): Reached {
    const out: Reached = { calls: [], stores: [], navs: [], models: [], files: new Set([start]) };
    const activeUnits = new Map<string, Set<Unit>>();
    const topLevel = new Set<string>();
    const queue: { file: string; ids: string[]; makes: string[] }[] = [];
    const done = { ids: new Followed(), makes: new Followed() };
    let budget = MAX_UNITS;

    const activate = (file: string, u: Unit) => {
      let set = activeUnits.get(file);
      if (!set) activeUnits.set(file, (set = new Set()));
      if (set.has(u) || budget-- <= 0) return;
      set.add(u);
      out.files.add(file);
      queue.push({ file, ids: u.ids, makes: u.makes });
    };

    const body = seed === null ? this.bodies.get(start) : undefined;
    if (seed === null) {
      for (const file of body ? [start, body] : [start]) {
        topLevel.add(file);
        out.files.add(file);
        const f = this.project.files.get(file)!;
        f.units.forEach((u) => activate(file, u));
        // Whatever class the screen itself names (`extends GetView<LoginController>`) starts with it.
        queue.push({ file, ids: f.ids, makes: f.ids });
      }
    } else {
      queue.push({ file: start, ids: seed, makes: seed });
    }

    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      const { size } = this.known(item.ids);
      for (const { file, names, makes } of this.hits(item.file, item.ids, item.makes, done)) {
        // Another screen is a node of its own. Its data belongs to it, not to whoever links there.
        if (file !== start && file !== body && this.screens.has(file)) continue;
        const before = activeUnits.get(file)?.size ?? 0;
        const index = this.unitIndex.get(file)!;
        // The order decides what still fits into the budget, and which place in the code an arrow names.
        if (names.length > 1 && index.size < size) names.sort((a, b) => order(index, a) - order(index, b));
        for (const name of names) index.get(name)!.forEach((u) => activate(file, u));
        const touched = makes || (activeUnits.get(file)?.size ?? 0) > before;
        if (makes) for (const u of this.project.files.get(file)!.units) if (u.auto) activate(file, u);
        if (touched && file !== start) topLevel.add(file);
      }
    }

    /** Named without a word on what is done to it. Counts as a read, but only if nothing else says more. */
    const mentioned: Reached['models'] = [];
    for (const file of new Set([start, ...activeUnits.keys(), ...topLevel])) {
      const f = this.project.files.get(file)!;
      const active = activeUnits.get(file);
      const live = (pos: number) => {
        if (range && file === start && pos >= range.start && pos < range.end) return true;
        const unit = unitAt(f.units, pos);
        if (unit) return !!active?.has(unit);
        // Class fields and other code outside functions counts once the file is in use.
        return topLevel.has(file) && !f.routes.some((r) => r.pos <= pos && pos < r.end);
      };
      for (const fact of f.calls) if (live(fact.pos)) out.calls.push({ file, fact });
      for (const fact of f.stores) if (!fact.param && live(fact.pos)) out.stores.push({ file, fact });
      for (const call of this.helperCalls(file)) {
        for (const h of this.tableHelpers.get(call.callee) ?? []) {
          if (h.index !== call.index || !live(call.pos) || (h.file !== file && this.sight(file).at(h.file) === undefined)) continue;
          out.stores.push({ file, fact: { pos: call.pos, line: call.line, name: call.name, op: h.store.op, engine: h.store.engine } });
        }
      }
      for (const fact of f.navs) if (live(fact.pos)) out.navs.push({ file, fact });
      if (!this.models.size) continue;
      const use = (id: string, from: number, to: number) => {
        const table = this.models.has(id) && !f.tables.some((t) => t.model === id) ? this.modelIn(file, id) : undefined;
        if (!table) return;
        const ops = f.modelOps.filter((o) => o.name === id && o.pos >= from && o.pos < to);
        if (ops.length) for (const o of ops) out.models.push({ file, table, op: o.op, line: o.line });
        else mentioned.push({ file, table, op: 'read', line: 1 });
      };
      for (const u of active ?? []) for (const id of u.ids) use(id, u.start, u.end);
      // A handler written right into the route is no function with a name of its own.
      if (file === start && range && seed) for (const id of seed) use(id, range.start, range.end);
    }
    const said = new Set(out.models.map((o) => o.table.name));
    for (const m of mentioned) {
      if (said.has(m.table.name)) continue;
      said.add(m.table.name);
      out.models.push(m);
    }
    return out;
  }

  /** The calls of a file that may go to a helper which opens a table by parameter: few of the thousands it can have. */
  private helperCalls(file: string): FileFacts['named'] {
    return remember(this.helperCache, file, () => this.project.files.get(file)!.named.filter((c) => this.tableHelpers.has(c.callee)));
  }

  /**
   * The table behind a name, if this file can really see the model. Otherwise every `users` list on a screen
   * and every `type User` would seem to read the table.
   */
  private modelIn(file: string, id: string): { name: string; engine: string } | undefined {
    return remember(this.modelCache, `${file}\n${id}`, () => this.findModel(file, id));
  }

  private findModel(file: string, id: string): { name: string; engine: string } | undefined {
    const f = this.project.files.get(file)!;
    if (f.typeOnly.includes(id)) return undefined;
    const root = file.split('/')[0] + '/';
    let found = this.models.get(id)!;
    if (f.lang === 'jvm' || f.lang === 'swift' || f.lang === 'php') {
      found = found.filter((m) => m.file.startsWith(root) && this.project.files.get(m.file)!.lang === f.lang); // no import paths to check
    } else {
      const spec = f.bindings[id];
      const from = spec ? this.throughBarrels(this.resolver.resolve(file, spec)) : [...this.sight(file).files()];
      if (spec && !from.length) {
        // An alias we cannot follow (tsconfig paths) may lead to the model; an installed package does not.
        const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
        found = this.installed(name) ? [] : found.filter((m) => m.file.startsWith(root));
      } else {
        const direct = new Set(from);
        // models/index.js and models/__init__.py hand on what they import.
        const packages = [...direct].filter((k) => /\/(?:index\.\w+|__init__\.py)$/.test(k));
        found = found.filter((m) => direct.has(m.file) || packages.some((k) =>
          this.sight(k).at(m.file) !== undefined || (spec && m.file.startsWith(k.slice(0, k.lastIndexOf('/') + 1)))));
      }
    }
    // Two tables under one name: nobody knows which one.
    return new Set(found.map((m) => m.name.toLowerCase())).size === 1 ? found[0] : undefined;
  }

  private installed(name: string): boolean {
    return remember(this.installedCache, name, () => [...this.project.manifests.values()].some((text) => text.includes(`"${name}"`)));
  }

  // ---------- previews ----------

  /** The UI of a screen from top to bottom, with the components it uses unfolded where they are used. */
  private wireOf(screen: string): WireItem[] {
    const out: WireItem[] = [];
    const seen = new Set<string>();
    const walk = (file: string, component: string | null, depth: number) => {
      const f = this.project.files.get(file)!;
      // A JS file can hold several components: only the used one counts. Dart keeps a widget's state in a second class.
      const unit = component && f.lang === 'js' ? this.unitIndex.get(file)?.get(component)?.[0] : undefined;
      const inside = (pos: number) => !unit || (pos >= unit.start && pos < unit.end);
      const own = new Set(f.wire.map((w) => w.pos));
      const parts = [
        ...f.wire.filter((w) => inside(w.pos)).map((wire) => ({ pos: wire.pos, wire, use: '' })),
        // <Button>Save</Button> is already a piece. Looking inside Button would add a second one.
        ...f.uses.filter((u) => inside(u.pos) && !own.has(u.pos)).map((u) => ({ pos: u.pos, wire: undefined, use: u.name })),
      ].sort((a, b) => a.pos - b.pos);
      for (const p of parts) {
        if (out.length >= 40) return;
        if (p.wire) {
          const { kind, label } = p.wire;
          const prev = out[out.length - 1];
          // Runs of unnamed icons and texts are noise.
          if (!label && prev?.kind === kind && !prev.label && kind !== 'input') continue;
          out.push(label ? { kind, label } : { kind });
        } else if (depth < 4 && !seen.has(p.use)) {
          seen.add(p.use);
          const target = this.componentFile(file, p.use);
          // components/ui/* are building blocks (dialog, card, …) without content of their own.
          if (target && !this.screens.has(target) && !/\/(ui|icons?)\/[^/]+$/.test(target)) walk(target, p.use, depth + 1);
        }
      }
    };
    walk(this.bodies.get(screen) ?? screen, null, 0);
    return pickWire(out);
  }

  private componentFile(from: string, name: string): string | undefined {
    const f = this.project.files.get(from)!;
    if (f.lang === 'js') {
      const spec = f.bindings[name];
      if (spec) return this.throughBarrels(this.resolver.resolve(from, spec)).find((k) => this.unitIndex.get(k)?.has(name) || !/\/index\.\w+$/.test(k));
      return this.unitIndex.get(from)?.has(name) ? from : undefined;
    }
    const root = from.split('/')[0] + '/';
    const files = (this.classFiles.get(name) ?? []).filter((k) => k !== from && k.startsWith(root));
    return files.length === 1 ? files[0] : undefined;
  }

  private isPhone(file: string): boolean {
    if (this.project.files.get(file)!.lang !== 'js') return true;
    return /"(react-native|expo)"\s*:/.test(this.packageOf(file).text);
  }

  private addColumns(): void {
    const tables = new Map([...this.nodes.values()].filter((n) => n.kind === 'table').map((n) => [n.id, n]));
    const found = new Map<string, Map<string, Column>>();
    for (const f of this.project.files.values()) {
      for (const { table, columns } of f.columns) {
        const id = `db:${table.toLowerCase()}`;
        if (!tables.has(id)) continue;
        const all = found.get(id) ?? new Map<string, Column>();
        found.set(id, all);
        for (const c of columns) {
          const prev = all.get(c.name);
          if (!prev && all.size < MAX_COLUMNS) all.set(c.name, { ...c });
          else if (prev && !prev.type) prev.type = c.type; // the migration knows the type, an insert only the name
        }
      }
    }
    for (const [id, columns] of found) if (columns.size) tables.get(id)!.columns = [...columns.values()];
  }

  // ---------- edges ----------

  private text(ref: Ref, f: FileFacts): string | undefined {
    if (ref.text !== undefined) return ref.text;
    const full = ref.constant!;
    const last = full.split('.').pop()!;
    // Own ones only: every object also has a `toString`.
    const here = (name: string) => (Object.hasOwn(f.constants, name) ? f.constants[name] : undefined);
    return here(full) ?? this.constants.get(full) ?? here(last) ?? this.constants.get(last) ?? undefined;
  }

  // ---------- an API outside of the project ----------

  /** Set when the project only calls a backend and does not have one. */
  private api: FlowGraph['api'];

  private findApi(routes: number): FlowGraph['api'] {
    let calls = 0;
    const hosts: string[] = [];
    for (const f of this.project.files.values()) {
      calls += f.calls.length;
      for (const [name, value] of Object.entries(f.constants)) {
        if (!/(?:base|api|server|backend)\w*(?:ur[li]|host|endpoint|domain)$|^(?:base|api)$/i.test(name) || !/^https?:/.test(value)) continue;
        const { host } = parseUrl(value);
        if (host && !host.includes('*')) hosts.push(host);
      }
    }
    if (!calls || routes * CALLS_PER_ROUTE > calls) return undefined;
    const host = sharedHost(hosts);
    return host ? { host } : {};
  }

  /** One box per service, except for the app's own API: that one is split by topic (groups.ts). */
  private groupApi(nodes: FlowNode[]): void {
    const all = nodes.filter((n) => n.kind === 'api' && n.method !== 'CALL');
    const count = new Map<string, number>();
    for (const n of all) count.set(n.sub, (count.get(n.sub) ?? 0) + 1);
    const [top] = [...count].filter(([host]) => host).sort((a, b) => b[1] - a[1]);
    // Calls without a host go to the app's own API, so then the most used host is somebody else's.
    if (this.api && !this.api.host && !count.has('') && top?.[1] > ONE_HOST) this.api = { host: top[0] };
    for (const n of all) {
      if (!n.sub) n.sub = this.api?.host ?? '';
      else if (n.sub !== this.api?.host) n.group = n.sub;
    }
    // A server the code names, but that no screen calls.
    if (this.api?.host && !all.some((n) => n.sub === this.api!.host)) this.api = {};
  }

  private linkData(id: string, r: Reached): void {
    for (const { file, fact } of r.stores) {
      if (fact.maybe && !this.prismaTables.has(`${file.split('/')[0]}/${fact.name.text}`)) continue;
      const said = this.text(fact.name, this.project.files.get(file)!)?.replace(/^\//, '').split('/')[0];
      const name = (fact.prisma && this.prismaTables.get(`${file.split('/')[0]}/${said}`)) || said;
      if (name && /^[\w.-]+$/.test(name)) this.edge(id, this.table(name, fact.engine, file, fact.line).id, 'data', fact.op, file, fact.line);
    }
    for (const { file, table, op, line } of r.models) {
      this.edge(id, this.table(table.name, table.engine, file, line).id, 'data', op, file, line);
    }
  }

  private indexRoutes(routes: Route[]): RouteIndex {
    const byLast = new Map<string, Route[]>();
    for (const r of routes) push(byLast, lastStatic(r.segments), r);
    const byParam = new Map<number, Route[]>();
    for (const r of [...byLast.values()].flat()) if (r.segments.at(-1) === '*') push(byParam, r.segments.length, r);
    return { byLast, byParam };
  }

  /** The route a call goes to, or a stand-in for one we do not have. Undefined: no call to a backend at all. */
  private callTarget(file: string, fact: Fact<'calls'>, routes: RouteIndex, callables: Map<string, FlowNode>): FlowNode | undefined {
    const text = this.text(fact.url, this.project.files.get(file)!);
    if (text === undefined) return undefined;
    // A constant of the same name that is no path: `endpoint = 'Unknown'`.
    if (fact.url.text === undefined && !text.includes('/') && /[A-Z\s]/.test(text) && !fact.callable) return undefined;
    if (fact.callable) {
      return callables.get(text) ?? this.node({ id: `miss:CALL ${text}`, lane: 'be', label: text, method: 'CALL', file: '', line: 0, ...(this.api ? { kind: 'api', sub: 'cloud function', group: 'Cloud functions' } : { kind: 'missing', sub: 'no code found', group: 'Not found' }) });
    }
    const url = parseUrl(text);
    if (url.segments.length === 0 && !url.host) return undefined;
    if (/\.(json|png|jpe?g|svg|webp|gif|mp[34]|pdf|css|js|html?|riv|ttf)$/i.test(url.segments.at(-1) ?? '')) return undefined; // static file
    const last = lastStatic(url.segments);
    const route = last
      ? bestRoute(fact.method, url.segments, routes.byLast.get(last) ?? []) ??
        // "/users/me" may be served by "/users/:id".
        bestRoute(fact.method, url.segments, routes.byParam.get(url.segments.length) ?? [])
      : undefined;
    if (route) return route.node;
    const label = pathString(url.segments.map((s) => (s === '*' ? ':id' : s)));
    if (url.host && url.host !== '*') {
      if (this.api) return this.node({ id: `api:${fact.method} ${url.host}${label}`, lane: 'be', kind: 'api', label, method: fact.method, sub: url.host, file: '', line: 0 });
      return this.node({ id: `ext:${url.host}`, lane: 'be', kind: 'external', label: url.host, sub: 'third-party API', group: 'External APIs', file: '', line: 0 });
    }
    if (!last) return undefined;
    return this.node({ id: `miss:${fact.method} ${label}`, lane: 'be', label, method: fact.method, file: '', line: 0, ...(this.api ? { kind: 'api', sub: '' } : { kind: 'missing', sub: 'no code found' }) });
  }

  private indexNavigation() {
    const byKey = new Map<string, FlowNode>();
    const byPath: { segments: string[]; method: string; node: FlowNode }[] = [];
    const byClass = new Map<string, FlowNode>();
    for (const [file, node] of this.screens) {
      for (const c of this.project.files.get(file)!.classes) byClass.set(c, node);
      if (node.sub.startsWith('/')) byPath.push({ segments: parseUrl(node.sub).segments, method: 'ANY', node });
    }
    for (const [key, f] of this.project.files) {
      for (const def of f.navDefs) {
        const routed = f.lang === 'js' ? this.routedFile(key, def.components)?.file : undefined;
        const node = routed ? this.screens.get(routed) : def.components.map((c) => byClass.get(c)).find(Boolean);
        if (!node) continue;
        if (def.key.constant) byKey.set(def.key.constant, node);
        const text = this.text(def.key, f);
        if (text) {
          byKey.set(text, node);
          if (def.path && f.lang !== 'js') {
            byPath.push({ segments: parseUrl(text).segments, method: 'ANY', node });
            if (node.sub.endsWith('.dart')) node.sub = text;
          }
        }
      }
    }
    return { byKey, byPath, byClass };
  }

  private navTarget(file: string, ref: Ref, ix: ReturnType<Linker['indexNavigation']>): FlowNode | undefined {
    if (ref.constant) {
      const hit = ix.byKey.get(ref.constant) ?? ix.byClass.get(ref.constant);
      if (hit) return hit;
    }
    const text = this.text(ref, this.project.files.get(file)!);
    if (!text) return undefined;
    const hit = ix.byKey.get(text);
    if (hit) return hit;
    if (!text.startsWith('/')) return undefined;
    const root = file.split('/')[0] + '/';
    const { segments } = parseUrl(text);
    // Page links are absolute, so unlike API calls they must match in full.
    return ix.byPath.find((p) => p.node.file.startsWith(root) && p.segments.length === segments.length &&
      p.segments.every((s, i) => s === '*' || segments[i] === '*' || s === segments[i]))?.node;
  }
}

/**
 * A card has room for a few pieces, a long screen has forty. Keep what tells screens apart: one title, on
 * top (helpers above the main return can come first in the code), then fields, buttons and big blocks.
 */
function pickWire(all: WireItem[]): WireItem[] {
  const title = all.find((w) => w.kind === 'title' && w.label) ?? all.find((w) => w.kind === 'title');
  const seen = new Map<string, number>();
  const rest = all.filter((w) => {
    if (w.kind === 'title') return false;
    const key = `${w.kind}\n${w.label ?? ''}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n === 0 || (w.kind === 'input' && !w.label && n < 3); // three unnamed fields are still a form
  });
  const limit: Partial<Record<WireItem['kind'], number>> = { text: 2, button: 3, image: 1, list: 1, map: 1, chart: 1, tabs: 1, toggle: 2, input: 5 };
  const used = new Map<string, number>();
  const kept = rest.filter((w) => {
    const n = (used.get(w.kind) ?? 0) + 1;
    used.set(w.kind, n);
    return n <= (limit[w.kind] ?? 1);
  });
  for (let i = kept.length - 1; i >= 0 && kept.length > MAX_WIRE - 1; i--) if (kept[i].kind === 'text') kept.splice(i, 1);
  return [...(title ? [title] : []), ...kept.slice(0, MAX_WIRE - 1)];
}

/** Position of a name among the functions of a file. */
function order(index: Map<string, Unit[]>, name: string): number {
  return index.get(name)![0].start;
}

/** `map.get(key)`, worked out on first use. An undefined result is remembered as well. */
function remember<K, V>(map: Map<K, V>, key: K, make: (key: K) => V): V {
  const known = map.get(key);
  if (known !== undefined || map.has(key)) return known!;
  const value = make(key);
  map.set(key, value);
  return value;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** The function around a position. They are sorted and never overlap (see `units` in extract.ts). */
function unitAt(units: Unit[], pos: number): Unit | undefined {
  let lo = 0;
  let hi = units.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (units[mid].start <= pos) lo = mid + 1;
    else hi = mid;
  }
  const u = units[lo - 1];
  return u && pos < u.end ? u : undefined;
}

const lastStatic = (segments: string[]) => segments.filter((s) => s !== '*').at(-1)?.toLowerCase() ?? '';

/**
 * Add the links the user's AI suggested. A link from a "not found" call to a real endpoint replaces the
 * placeholder. Links whose nodes are gone are skipped: the code has moved on since the AI was asked.
 */
export function applyAiLinks(graph: FlowGraph, links: AiLink[]): FlowGraph {
  if (links.length === 0) return graph;
  const ids = new Map(graph.nodes.map((n) => [n.id, n]));
  let nodes = graph.nodes;
  let edges = graph.edges;
  for (const link of links) {
    const from = ids.get(link.from);
    const to = ids.get(link.to);
    if (!from || !to || from === to) continue;
    if (from.kind === 'missing' || from.kind === 'api') {
      edges = edges.map((e) => (e.to === from.id ? { ...e, to: to.id, source: 'ai' as const, why: link.why } : e));
      nodes = nodes.filter((n) => n !== from);
      ids.delete(from.id);
    } else if (!edges.some((e) => e.from === from.id && e.to === to.id)) {
      const op: FlowOp = /^(POST|PUT|PATCH|DELETE)$/.test(to.method ?? '') ? 'write' : 'read';
      edges = [...edges, { from: from.id, to: to.id, kind: to.lane === 'db' ? 'data' : 'call', op, source: 'ai', file: from.file, line: from.line, why: link.why }];
    }
  }
  return { ...graph, nodes, edges };
}

