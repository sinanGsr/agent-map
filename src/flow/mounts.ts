// Under which address a router hangs: `app.use('/boats', boats)`, where `boats` may be a router of the same file, of
// another one, or a router that has routers of its own. Express and its kind, FastAPI, Flask and Django's include().
import type { FileFacts } from './extract';
import { type Project, type Resolver } from './resolve';

interface Mount {
  /** Where the line with `use` is, and on which router. */
  file: string;
  on: string;
  prefix: string;
  instead?: boolean;
}

/** For a file whose routers cannot be told apart from outside. */
const WHOLE = '*';
/** Routers in routers. Also the end of two that mount each other. */
const MAX_DEPTH = 8;

export class Mounts {
  /** "<file>\n<router>" -> where it is mounted. */
  private readonly of = new Map<string, Mount>();

  constructor(private readonly project: Project, private readonly resolver: Resolver) {
    for (const [file, f] of project.files) {
      const routers = new Set([...f.routes, ...f.mounts].map((x) => x.on));
      for (const m of f.mounts) {
        const mount: Mount = { file, on: m.on ?? WHOLE, prefix: m.prefix, instead: m.instead };
        const first = m.ids[0];
        const bound = f.lang === 'py' ? f.pyNames && first in f.pyNames : first in f.bindings;
        if (!bound && m.ids.length === 1 && routers.has(first)) {
          if (first !== m.on) this.set(file, first, mount);
          continue;
        }
        const targets = f.lang === 'py' ? [this.python(file, m.ids)] : m.ids.map((id, i) => this.script(file, id, m.ids[i + 1]));
        for (const t of targets) if (t && t.file !== file) this.set(t.file, t.router, mount);
      }
    }
  }

  /** The whole path of a route, with the prefixes of all routers around it. */
  pathOf(file: string, r: FileFacts['routes'][number]): string {
    let path = r.path;
    let at: Mount | undefined = this.find(file, r.on);
    if (at?.instead && r.own) path = path.slice(r.own.length);
    for (let i = 0; at && i < MAX_DEPTH; i++) {
      path = `${at.prefix}/${path}`;
      at = this.find(at.file, at.on);
    }
    return path;
  }

  private find(file: string, router: string | undefined): Mount | undefined {
    return this.of.get(`${file}\n${router}`) ?? this.of.get(`${file}\n${WHOLE}`);
  }

  private set(file: string, router: string | undefined, mount: Mount): void {
    const known = router !== undefined && this.project.files.get(file)!.routes.some((r) => r.on === router);
    const key = `${file}\n${known ? router : WHOLE}`;
    // `app.use(boats)` after `app.use('/boats', boats)` says nothing new.
    if (mount.prefix || !this.of.has(key)) this.of.set(key, mount);
  }

  /** JS: the file a name comes from, through index files. `next`: the `users` of `routes.users`. */
  private script(file: string, id: string, next: string | undefined): { file: string; router?: string } | undefined {
    const { bindings } = this.project.files.get(file)!;
    let at = this.resolver.resolve(file, id.startsWith('.') ? id : bindings[id] ?? '')[0] as string | undefined;
    if (!at) return undefined;
    let name = id;
    for (let i = 0; i < 5; i++) {
      const inner: Record<string, string> = this.project.files.get(at)!.bindings;
      // A router of this file with a name it also has outside of it.
      const found: string | undefined = name in inner ? name : next !== undefined && next in inner ? next : undefined;
      const to: string | undefined = found && this.resolver.resolve(at, inner[found])[0];
      if (!found || !to || to === at) break;
      at = to;
      name = found;
    }
    return { file: at, router: name };
  }

  /** Python: `users.router` -> the file of `users`, through `from … import … as …`. */
  private python(file: string, names: string[], depth = 0): { file: string; router?: string } | undefined {
    const from = this.project.files.get(file)!.pyNames;
    const full = [from && names[0] in from ? from[names[0]] : names[0], ...names.slice(1)].join('.');
    const dots = /^\.*/.exec(full)![0];
    const parts = full.slice(dots.length).split('.');
    // The longest part of the name that is a file. What follows is a name in it.
    for (let cut = parts.length; cut > 0; cut--) {
      const at = this.resolver.resolve(file, dots + parts.slice(0, cut).join('.'))[0];
      if (!at) continue;
      const rest = parts.slice(cut);
      const inner = this.project.files.get(at)!.pyNames;
      if (rest.length && at !== file && inner && rest[0] in inner && depth < 5) return this.python(at, rest, depth + 1);
      return { file: at, router: rest[0] };
    }
    return undefined;
  }
}
