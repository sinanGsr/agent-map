// Import specifiers -> files. Heuristic on purpose: no compiler, no tsconfig evaluation.
import type { FileFacts } from './extract';

export interface Project {
  /** File key -> facts. A key is "<root>/<path>". */
  files: Map<string, FileFacts>;
  /** package.json, pubspec.yaml and go.mod contents by key. */
  manifests: Map<string, string>;
}

const JS_EXT = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'];

export const dirname = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')));

export function join(dir: string, rel: string): string {
  const out = dir ? dir.split('/') : [];
  for (const seg of rel.split('/')) {
    if (seg === '..') out.pop();
    else if (seg && seg !== '.') out.push(seg);
  }
  return out.join('/');
}

export class Resolver {
  private readonly byDir = new Map<string, string[]>();
  /** Dart package name / npm package name -> folder. */
  private readonly dartPackages = new Map<string, string>();
  private readonly npmPackages = new Map<string, string>();
  private readonly npmDirs: string[] = [];
  private readonly goModules: { module: string; dir: string }[] = [];
  private readonly cache = new Map<string, string[]>();

  constructor(private readonly project: Project) {
    for (const key of project.files.keys()) {
      const dir = dirname(key);
      const list = this.byDir.get(dir);
      if (list) list.push(key);
      else this.byDir.set(dir, [key]);
    }
    for (const [key, text] of project.manifests) {
      const dir = dirname(key);
      if (key.endsWith('pubspec.yaml')) {
        const name = /^name:\s*(\w+)/m.exec(text)?.[1];
        if (name) this.dartPackages.set(name, dir);
      } else if (key.endsWith('package.json')) {
        this.npmDirs.push(dir);
        const name = /"name"\s*:\s*"([^"]+)"/.exec(text)?.[1];
        if (name) this.npmPackages.set(name, dir);
      } else if (key.endsWith('go.mod')) {
        const module = /^module\s+(\S+)/m.exec(text)?.[1];
        if (module) this.goModules.push({ module, dir });
      }
    }
    this.npmDirs.sort((a, b) => b.length - a.length); // nearest first
  }

  resolve(from: string, spec: string): string[] {
    const id = `${dirname(from)}\n${spec}`;
    let hit = this.cache.get(id);
    if (!hit) this.cache.set(id, (hit = this.find(from, spec, this.project.files.get(from)!.lang)));
    return hit;
  }

  /** Files that need no import: a Go package is its whole folder. */
  siblings(key: string): string[] {
    return this.project.files.get(key)!.lang === 'go' ? this.byDir.get(dirname(key))! : [];
  }

  private find(from: string, spec: string, lang: string): string[] {
    const has = (k: string) => this.project.files.has(k);
    if (lang === 'js') {
      const bases: string[] = [];
      if (spec.startsWith('.')) bases.push(join(dirname(from), spec));
      else {
        const pkg = this.npmDirs.find((d) => from.startsWith(d + '/')) ?? from.split('/')[0];
        const bare = spec.replace(/^(@|~|#)\//, '');
        bases.push(join(pkg, 'src/' + bare), join(pkg, bare), join(pkg, 'app/' + bare));
        for (const [name, dir] of this.npmPackages) {
          if (spec === name) bases.push(join(dir, 'src/index'), join(dir, 'index'));
          else if (spec.startsWith(name + '/')) bases.push(join(dir, spec.slice(name.length + 1)), join(dir, 'src/' + spec.slice(name.length + 1)));
        }
      }
      for (const b of bases) {
        for (const ext of JS_EXT) if (has(b + ext)) return [b + ext];
        const ts = b.replace(/\.js$/, '.ts'); // ESM TypeScript imports "./x.js"
        if (ts !== b && has(ts)) return [ts];
      }
      return [];
    }
    if (lang === 'dart') {
      const pkg = /^package:(\w+)\/(.*)$/.exec(spec);
      const dir = pkg && this.dartPackages.get(pkg[1]);
      const key = pkg ? (dir !== null && dir !== undefined ? join(dir, 'lib/' + pkg[2]) : '') : join(dirname(from), spec);
      return has(key) ? [key] : [];
    }
    if (lang === 'go') {
      for (const { module, dir } of this.goModules) {
        if (spec === module || spec.startsWith(module + '/')) return this.byDir.get(join(dir, spec.slice(module.length))) ?? [];
      }
      return [];
    }
    if (lang === 'py') {
      const dots = /^\.*/.exec(spec)![0].length;
      const rel = spec.slice(dots).replace(/\./g, '/');
      let dir = dirname(from);
      for (let i = 1; i < dots; i++) dir = dirname(dir);
      for (;;) {
        const base = join(dir, rel);
        const found = [`${base}.py`, `${base}/__init__.py`].filter(has);
        if (found.length || dots || !dir) return found;
        dir = dirname(dir);
      }
    }
    return [];
  }
}
