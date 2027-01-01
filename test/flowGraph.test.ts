import { describe, expect, it } from 'vitest';
import { buildPrompt, parseAnswer } from '../src/flow/aiLinks';
import { extract, LANG_BY_EXT } from '../src/flow/extract';
import { applyAiLinks, buildGraph } from '../src/flow/link';
import { sharedHost } from '../src/flow/paths';
import type { FlowGraph } from '../src/shared/flow';
import { affected, impactOf, nodesOfFile } from '../webview/flow/impact';
import { curves, layout, mainLines, pathThrough, subgraph } from '../webview/flow/layout';

function graphOf(files: Record<string, string>): FlowGraph {
  const facts = new Map();
  const manifests = new Map();
  for (const [key, text] of Object.entries(files)) {
    if (/(package\.json|pubspec\.yaml|go\.mod)$/.test(key)) manifests.set(key, text);
    else facts.set(key, extract(text, LANG_BY_EXT[key.split('.').pop()!]));
  }
  return buildGraph({ files: facts, manifests });
}
const show = (g: FlowGraph) => {
  const name = new Map(g.nodes.map((n) => [n.id, `${n.method ? n.method + ' ' : ''}${n.label}`]));
  return g.edges.map((e) => `${name.get(e.from)} -${e.op}-> ${name.get(e.to)}`).sort();
};

/** A Flutter app and an Express backend in two folders, like a real two-repo workspace. */
const APP: Record<string, string> = {
  'app/pubspec.yaml': 'name: boats\n',
  'app/lib/routes.dart': `import 'pages/login_page.dart';\nimport 'pages/home_page.dart';\nclass R { static const login = '/login'; static const home = '/home'; }\nfinal pages = [\n  GetPage(name: R.login, page: () => LoginPage()),\n  GetPage(name: R.home, page: () => const HomePage()),\n];`,
  'app/lib/pages/login_page.dart': `import '../auth_controller.dart';\nclass LoginPage extends StatelessWidget {\n  final c = AuthController();\n  Widget build(BuildContext context) {\n    return Button(onTap: () { c.signIn(); Get.offAllNamed(R.home); });\n  }\n}`,
  'app/lib/pages/home_page.dart': `import 'package:boats/api.dart';\nclass HomePage extends StatelessWidget {\n  Widget build(BuildContext context) {\n    return FutureBuilder(future: BoatApi().listBoats());\n  }\n}`,
  // The controller only knows the interface; the request is in the implementation.
  'app/lib/auth_controller.dart': `import 'auth_repository.dart';\nclass AuthController {\n  final AuthRepository repo;\n  Future<void> signIn() async {\n    await repo.requestToken();\n  }\n}`,
  'app/lib/auth_repository.dart': `abstract class AuthRepository {\n  Future<void> requestToken();\n}`,
  'app/lib/auth_repository_impl.dart': `import 'auth_repository.dart';\nclass AuthRepositoryImpl implements AuthRepository {\n  Future<void> requestToken() async {\n    await http.post(Uri.parse('$baseUrl/auth/login'));\n  }\n  Future<void> dropAccount() async {\n    await http.delete(Uri.parse('$baseUrl/account'));\n  }\n}`,
  'app/lib/api.dart': `class BoatApi {\n  Future<List> listBoats() async {\n    return http.get(Uri.parse('$baseUrl/boats'));\n  }\n  Future<List> weather() async {\n    return http.get(Uri.parse('$baseUrl/forecast'));\n  }\n}`,
  'server/index.js': `const express = require('express');\nconst app = express();\nconst boats = require('./boats');\nconst { login } = require('./auth');\napp.use('/api/boats', boats);\napp.post('/api/auth/login', login);`,
  'server/boats.js': `const router = require('express').Router();\nrouter.get('/', async (req, res) => {\n  res.json(await pool.query('SELECT * FROM boats JOIN owners ON true'));\n});\nmodule.exports = router;`,
  'server/auth.js': `exports.login = async (req, res) => {\n  await pool.query('INSERT INTO sessions (id) VALUES (1)');\n};`,
};

describe('buildGraph', () => {
  it('connects database, backend and frontend across two folders', () => {
    expect(show(graphOf(APP))).toEqual([
      'GET /api/boats -read-> boats',
      'GET /api/boats -read-> owners',
      'Home -read-> GET /api/boats',
      'Login -read-> Home',
      'Login -write-> POST /api/auth/login',
      'POST /api/auth/login -write-> sessions',
    ]);
  });

  it('puts login into an Auth box and knows which files a screen is made of', () => {
    const g = graphOf(APP);
    expect(g.nodes.filter((n) => n.group === 'Auth').map((n) => n.label).sort()).toEqual(['/api/auth/login', 'Login']);
    expect(nodesOfFile(g, 'app/lib/auth_controller.dart')).toEqual(['fe:app/lib/pages/login_page.dart']);
  });

  it('keeps a call without a route as a "missing" node', () => {
    const g = graphOf({ ...APP, 'server/auth.js': '', 'server/index.js': APP['server/index.js'].replace(/.*login.*/g, '') });
    expect(g.nodes.filter((n) => n.kind === 'missing').map((n) => `${n.method} ${n.label}`)).toEqual(['POST /auth/login']);
    expect(g.api).toBeUndefined();
  });

  it('draws the API of a project without a backend as an API, with its arrows', () => {
    const { 'server/index.js': _a, 'server/boats.js': _b, 'server/auth.js': _c, ...app } = APP;
    const g = graphOf(app);
    expect(g.nodes.filter((n) => n.lane === 'be').map((n) => `${n.kind} ${n.method} ${n.label} ${n.group}`).sort()).toEqual(['api GET /boats API', 'api POST /auth/login API']);
    expect(show(g).filter((l) => l.includes('GET') || l.includes('POST'))).toEqual(['Home -read-> GET /boats', 'Login -write-> POST /auth/login']);
    expect(g.api).toEqual({});
    const scene = layout(g, { fold: false, keepEmpty: true, leaveOut: ['db'] });
    expect(scene.bands.map((b) => b.lane)).toEqual(['be', 'fe']);
    expect(curves(scene).filter((c) => c.link.kind === 'call')).toHaveLength(2);
  });

  it('names the host of the API, and gives every other service a box of its own', () => {
    const page = (calls: string) => `export default function P() { useEffect(() => { ${calls} }); return <p>x</p>; }`;
    const g = graphOf({
      'web/lib/config.ts': `export const API_BASE_URL = 'https://api.boats.com/v1';`,
      'web/app/x/page.tsx': page("fetch(`${API_BASE_URL}/boats`); fetch('https://maps.example.org/geo/find');"),
    });
    expect(g.api).toEqual({ host: 'api.boats.com' });
    expect([sharedHost(['dev-api.boats.com', 'api.boats.com']), sharedHost(['a.co.uk', 'b.co.uk']), sharedHost(['x.com', 'y.org']), sharedHost([])]).toEqual(['boats.com', undefined, undefined, undefined]);
    expect(g.nodes.filter((n) => n.kind === 'api').map((n) => [n.label, n.sub, n.group])).toEqual([['/boats', 'api.boats.com', 'API'], ['/geo/find', 'maps.example.org', 'maps.example.org']]);
  });

  it('survives names every object has, and constants that are no path', () => {
    const g = graphOf({ 'app/pubspec.yaml': 'name: a', 'app/lib/pages/a_page.dart': `class APage extends StatelessWidget {\n final endpoint = 'Unknown';\n Widget build(c) { dio.get(x.toString); dio.get(endpoint); dio.get('/ok/it'); }\n}` });
    expect(g.nodes.filter((n) => n.lane === 'be').map((n) => n.label)).toEqual(['/ok/it']);
  });

  it('takes the direction from the route when the call hides its method', () => {
    const g = graphOf({
      'web/app/x/page.tsx': `export default function P() { return <a onClick={() => send('/api/save')}>x</a>; }`,
      'web/app/api/save/route.ts': `export async function POST() { return null; }`,
    });
    expect(show(g)).toEqual(['X -write-> POST /api/save']);
  });

  it('reads Next.js pages, route handlers and links', () => {
    const g = graphOf({
      'web/app/(shop)/boats/[id]/page.tsx': `import { load } from '@/lib/load';\nexport default function Page() { load(); return <Link href="/login">x</Link>; }`,
      'web/app/login/page.tsx': `export default function Page() { return null; }`,
      'web/lib/load.ts': `export const load = () => fetch('/api/boats/7');\nexport const other = () => fetch('/api/other');`,
      'web/app/api/boats/[id]/route.ts': `export async function GET() { return prisma.boat.findUnique({}); }`,
    });
    expect(show(g)).toEqual(['Boats detail -read-> GET /api/boats/:id', 'Boats detail -read-> Login', 'GET /api/boats/:id -read-> Boat']);
  });
});

describe('constants', () => {
  it('uses the owner to tell apart constants with the same name', () => {
    const g = graphOf({
      'web/app/x/page.tsx': `import { COL } from '../../lib/col';\nexport default function P() { return getDocs(collection(firestore, COL.members)); }`,
      'web/lib/col.ts': `export const COL = {\n  members: 'members_v2',\n};`,
      'web/lib/strings.ts': `export const t = {\n  members: 'All members',\n};`,
    });
    expect(show(g)).toEqual(['X -read-> members_v2']);
  });
});

describe('tables passed as a parameter', () => {
  it('finds them at the caller, through a second helper too', () => {
    const g = graphOf({
      'web/app/trips/page.tsx': `import { useTrips } from '../../lib/q';\nexport default function P() { return useTrips(); }`,
      'web/app/log/page.tsx': `import { usePaged } from '../../lib/q';\nexport default function P() { return usePaged<Row>('audit', 5); }`,
      'web/lib/q.ts': `import { getDocs, collection } from 'firebase/firestore';\nexport function usePaged<T>(name: string, size: number) {\n  return getDocs(collection(db, name));\n}\nexport function useTrips() {\n  return usePaged('trips', 9);\n}`,
    });
    expect(show(g)).toEqual(['Log -read-> audit', 'Trips -read-> trips']);
  });
});

describe('previews', () => {
  it('unfolds components where the screen uses them, and knows phones from browsers', () => {
    const g = graphOf({
      'web/package.json': '{"name":"web"}',
      'web/app/login/page.tsx': `import { LoginForm } from '../../parts/login-form';\nexport default function P() { return <main><h1>Welcome back</h1><LoginForm /><button>Need help?</button></main>; }`,
      'web/parts/login-form.tsx': `export function Other() { return <button>Wrong</button>; }\nexport function LoginForm() { return <form><input placeholder="Email" /><button>Log in</button></form>; }`,
      'mobile/pubspec.yaml': 'name: m\n',
      'mobile/lib/home_page.dart': `class HomePage extends StatelessWidget {\n  Widget build(BuildContext c) => Text('Hi');\n}`,
    });
    const login = g.nodes.find((n) => n.label === 'Login')!;
    expect(login.device).toBe('browser');
    expect(login.wire!.map((w) => `${w.kind}:${w.label}`)).toEqual(['title:Welcome back', 'input:Email', 'button:Log in', 'button:Need help?']);
    expect(g.nodes.find((n) => n.label === 'Home')!.device).toBe('phone');
  });

  it('collects the columns of a table', () => {
    const g = graphOf({ 'api/db/1.sql': 'CREATE TABLE trips (id uuid PRIMARY KEY, title text NOT NULL);' });
    expect(g.nodes[0].columns).toEqual([{ name: 'id', type: 'uuid' }, { name: 'title', type: 'text' }]);
  });
});

describe('AI links', () => {
  const { 'server/index.js': index, ...rest } = APP;
  // The backend calls it something else, so no rule can match it.
  const g = graphOf({ ...rest, 'server/index.js': index.replace('/api/auth/login', '/session/open') });
  const call = g.nodes.find((n) => n.kind === 'missing')!;
  const route = g.nodes.find((n) => n.label === '/session/open')!;

  it('asks with ids and replaces the placeholder with the real route', () => {
    expect(buildPrompt(g, [{ key: 'app', dir: '/x/app' }])).toContain(JSON.stringify(call.id));
    const { links, rejected } = parseAnswer(`Sure!\n\`\`\`json\n{"links":[{"from":${JSON.stringify(call.id)},"to":${JSON.stringify(route.id)},"why":"same form"},{"from":"x","to":"y"}]}\n\`\`\``, g);
    expect([links.length, rejected]).toEqual([1, 1]);
    const out = applyAiLinks(g, links);
    expect(out.nodes).not.toContain(call);
    expect(out.edges.find((e) => e.to === route.id)).toMatchObject({ source: 'ai', why: 'same form', op: 'write' });
    expect(g.nodes).toContain(call); // the input is not changed
  });

  it('refuses links of the wrong kind, and answers without JSON', () => {
    const table = g.nodes.find((n) => n.kind === 'table')!;
    expect(parseAnswer(JSON.stringify({ links: [{ from: table.id, to: route.id }] }), g).links).toEqual([]);
    expect(() => parseAnswer('I could not find anything.', g)).toThrow();
  });
});

describe('impact', () => {
  const g = graphOf(APP);
  const id = (label: string) => g.nodes.find((n) => n.label === label)!.id;

  it('goes from a table over its routes to the screens, and no further', () => {
    const i = impactOf(g, [id('sessions')]);
    expect([...i.direct]).toEqual([id('/api/auth/login')]);
    expect([...i.indirect]).toEqual([id('Login')]);
    expect(i.via.get(id('Login'))).toBe(id('/api/auth/login'));
    expect(affected(g, i).map((n) => n.label)).toEqual(['Login', '/api/auth/login']);
  });

  it('starts from the code in a file, and lists who opens an affected screen', () => {
    const route = impactOf(g, nodesOfFile(g, 'server/boats.js'));
    expect([...route.source]).toEqual([id('/api/boats')]);
    expect([...route.direct]).toEqual([id('Home')]);
    expect([...route.entry]).toEqual([id('Login')]); // Login opens Home
    expect(nodesOfFile(g, 'server/unknown.js')).toEqual([]);
  });

  it('survives loops', () => {
    const e = (from: string, to: string) => ({ from, to, kind: 'call' as const, op: 'read' as const, source: 'code' as const, file: '', line: 1 });
    expect([...impactOf({ ...g, edges: [e('a', 'b'), e('b', 'a')] }, ['a']).direct]).toEqual(['b']);
  });
});

describe('flow layout', () => {
  const g = graphOf(APP);
  const id = (label: string) => g.nodes.find((n) => n.label === label)!.id;

  it('stacks database, backend and frontend without overlapping cards', () => {
    for (const fold of [false, true]) {
      const s = layout(g, { fold, merge: fold, keepEmpty: true });
      expect(s.bands.map((b) => b.lane)).toEqual(['db', 'be', 'fe']);
      expect(s.bands[0].y + s.bands[0].h).toBeLessThan(s.bands[1].y);
      s.cards.forEach((a, i) => s.cards.slice(i + 1).forEach((b) => {
        expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
      }));
    }
  });

  it('points arrows the way the data moves', () => {
    const c = curves(layout(g, { fold: false, keepEmpty: true }));
    const of = (a: string, b: string) => c.find((x) => x.link.from === id(a) && x.link.to === id(b))!;
    expect(of('/api/boats', 'boats')).toMatchObject({ startArrow: false, endArrow: true }); // read: down
    expect(of('Login', '/api/auth/login')).toMatchObject({ startArrow: true, endArrow: false }); // write: up
  });

  it('follows a flow from end to end without turning around', () => {
    const { path, context } = pathThrough(g, [id('Login')]);
    expect(path).toEqual(new Set([id('Login'), id('/api/auth/login'), id('sessions')]));
    expect(context).toEqual(new Set([id('Home')]));
    expect(subgraph(g, [id('Login')]).edges).toHaveLength(3); // the data of Home is not part of it
  });

  it('reduces many lines to the strongest, and leaves no linked box alone', () => {
    expect(mainLines(layout(g, { fold: false, keepEmpty: true }))).toBeNull(); // simple enough as it is
    const nodes = [...Array(60)].map((_, i) => ({
      id: `${i < 20 ? 'db' : i < 40 ? 'be' : 'fe'}:${i}`, lane: i < 20 ? ('db' as const) : i < 40 ? ('be' as const) : ('fe' as const),
      kind: 'screen' as const, label: `${i}`, sub: '', group: `g${i % 5}`, file: '', line: 1,
    }));
    const edges = [...Array(200)].map((_, i) => ({ from: nodes[20 + (i % 40)].id, to: nodes[(i * 7) % 20 + (i % 40 >= 20 ? 20 : 0)].id, kind: 'call' as const, op: 'read' as const, source: 'code' as const, file: '', line: 1 }));
    const s = layout({ roots: [], nodes, edges, owners: {}, ownerIds: [], fileCount: 0 }, { fold: false, keepEmpty: true });
    const main = mainLines(s)!;
    expect(main.length).toBeLessThanOrEqual(s.boxes.length * 2);
    const touched = new Set(main.flatMap((m) => [m.link.from, m.link.to]));
    expect(s.boxes.every((b) => touched.has(b.id))).toBe(true);
  });

  it('is fast and readable for a big repo', () => {
    const nodes = [...Array(3000)].map((_, i) => {
      const lane = (['db', 'be', 'fe'] as const)[i % 3];
      return { id: `${i}`, lane, kind: (['table', 'endpoint', 'screen'] as const)[i % 3], label: `n${i}`, sub: '', group: `g${i % 200}`, file: '', line: 1 };
    });
    const edges = [...Array(6000)].map((_, i) => ({ from: `${(i * 3 + 2) % 3000}`, to: `${(i * 3 + 1) % 3000}`, kind: 'call' as const, op: 'read' as const, source: 'code' as const, file: '', line: 1 }));
    const t = performance.now();
    const s = layout({ roots: [], nodes, edges, owners: {}, ownerIds: [], fileCount: 0 }, { fold: true, merge: true, keepEmpty: true });
    expect(performance.now() - t).toBeLessThan(300);
    expect(s.cards.length).toBeLessThanOrEqual(14 * 3);
  });
});
