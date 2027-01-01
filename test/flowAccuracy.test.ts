// Arrows that were wrong, and projects whose map was empty, before 0.0.7.
import { describe, expect, it } from 'vitest';
import { closeUpOf } from '../webview/flow/closeup';
import { extract, LANG_BY_EXT } from '../src/flow/extract';
import { buildGraph } from '../src/flow/link';
import { clean } from '../src/flow/text';
import type { FlowGraph } from '../src/shared/flow';

function graphOf(files: Record<string, string>): FlowGraph {
  const facts = new Map();
  const manifests = new Map();
  for (const [key, text] of Object.entries(files)) {
    if (/package\.json$/.test(key)) manifests.set(key, text);
    else facts.set(key, extract(text, LANG_BY_EXT[key.split('.').pop()!]));
  }
  return buildGraph({ files: facts, manifests });
}
const arrows = (files: Record<string, string>) => {
  const g = graphOf(files);
  const name = new Map(g.nodes.map((n) => [n.id, `${n.method ? n.method + ' ' : ''}${n.label}`]));
  return g.edges.map((e) => `${name.get(e.from)} -${e.op}-> ${name.get(e.to)}`).sort();
};
const screens = (files: Record<string, string>) => graphOf(files).nodes.filter((n) => n.lane === 'fe').map((n) => `${n.label} ${n.sub}`).sort();
const deps = (...names: string[]) => JSON.stringify({ name: 'x', dependencies: Object.fromEntries(names.map((n) => [n, '1'])) });
const EXPRESS = "const express = require('express');\nconst app = express();\n";
const DRIZZLE = "import { pgTable, text } from 'drizzle-orm/pg-core';\nexport const users = pgTable('users', { id: text('id') });";
const MONGOOSE = "const mongoose = require('mongoose');\nmodule.exports = mongoose.model('User', new mongoose.Schema({ email: String }));";

describe('regex literals', () => {
  it('cannot throw off the code after them', () => {
    for (const re of ['/^https?:\\/\\//', '/`/g', '/[(\'"]/g', '/[/(]/', '/ /g']) {
      const src = `f(a.replace(${re}, 'x')); g('y');`;
      const c = clean(src, 'js');
      expect([c.code.length, c.mask.length], re).toEqual([src.length, src.length]);
      expect(c.strings.map((s) => s.text), re).toEqual(['x', 'y']);
      expect(c.mask.endsWith("; g(' ');"), re).toBe(true);
    }
  });

  it('are told apart from division, JSX and Svelte tags', () => {
    for (const src of ['a / b / c', '(a + b) / 2 / c', 'x[1] / y / z', '<b>1 / 2</b>', '<A b={c} /><i>d</i>', '<p>per: / month</p>', '{#if a}<i>x</i>{/if}</i>', 'https://a.b/c', 'n++ / 2']) {
      expect(clean(src, 'js').mask, src).toBe(src);
    }
    expect(clean('return /(/.test(x)', 'js').mask).toBe('return / /.test(x)');
    expect(clean('l.filter((x) => /(/.test(x))', 'js').mask).toBe('l.filter((x) => / /.test(x))');
  });

  it('leave the arrow at the right route', () => {
    expect(arrows({
      'api/s.js': `${EXPRESS}function alpha(q, r) { const u = q.url.replace(/^https?:\\/\\//, ''); r.json(u); }\nfunction beta(q, r) { db.query('SELECT id FROM secrets'); }\napp.get('/alpha', alpha);\napp.get('/beta', beta);`,
    })).toEqual(['GET /beta -read-> secrets']);
  });
});

describe('ORM models', () => {
  it('need more than the same name on a screen', () => {
    const page = (body: string) => ({ 'app/web/package.json': deps('react'), 'app/web/src/pages/Team.tsx': body });
    expect(arrows({ 'app/server/schema.ts': DRIZZLE, ...page("export default function Team() { const users = ['a']; return <h1>{users.length}</h1>; }") })).toEqual([]);
    expect(arrows({ 'app/server/user.js': MONGOOSE, ...page('type User = { name: string };\nexport default function Team(p: { user: User }) { return <h1>{p.user.name}</h1>; }') })).toEqual([]);
    expect(arrows({ 'app/server/user.js': MONGOOSE, ...page("import type { User } from '../../../server/user';\nexport default function Team(p: { user: User }) { return <h1/>; }") })).toEqual([]);
    expect(arrows({
      'app/server/user.js': MONGOOSE, 'app/web/package.json': deps('react', 'firebase'),
      'app/web/src/pages/Team.tsx': "import { User } from 'firebase/auth';\nexport default function Team(p: { user: User }) { return <h1/>; }",
    })).toEqual([]);
  });

  it('are read or written as the code says, also in a handler without a name', () => {
    expect(arrows({
      'api/user.js': MONGOOSE,
      'api/s.js': `${EXPRESS}const User = require('./user');\nasync function add(q, r) { await User.create(q.body); }\napp.post('/a', add);\napp.get('/b', async (q, r) => r.json(await User.find().sort()));\napp.post('/c', async (q, r) => { const u = new User(q.body); await u.save(); });\napp.put('/d', async (q, r) => { await User.findByIdAndUpdate(q.id, q.body); });\napp.get('/e', async (q, r) => { r.json(await User.find().then((x) => log.create(x))); });`,
    })).toEqual(['GET /b -read-> User', 'GET /e -read-> User', 'POST /a -write-> User', 'POST /c -write-> User', 'PUT /d -write-> User']);
  });

  it('work for Drizzle, SQLAlchemy, Django and Eloquent', () => {
    expect(arrows({
      'api/schema.ts': DRIZZLE,
      'api/s.ts': "import express from 'express';\nimport { users } from './schema';\nimport * as schema from './schema';\nconst app = express();\napp.get('/u', async (q, r) => r.json(await db.select().from(users)));\napp.post('/u', async (q, r) => { await db.insert(schema.users).values({}); });",
    })).toEqual(['GET /u -read-> users', 'POST /u -write-> users']);
    expect(arrows({
      'api/models/__init__.py': 'from .book import Book\n',
      'api/models/book.py': "class Book(Base):\n    __tablename__ = 'books'\n",
      'api/main.py': "from fastapi import FastAPI\nfrom models import Book\napp = FastAPI()\n@app.get('/b')\ndef all_books(db):\n    return db.query(Book).all()\n@app.post('/b')\ndef add_book(db):\n    db.add(Book())\n@app.delete('/b')\ndef drop_book(db):\n    db.query(Book).filter(Book.id == 1).delete()\n",
    })).toEqual(['DELETE /b -write-> books', 'GET /b -read-> books', 'POST /b -write-> books']);
    expect(arrows({
      'api/shop/models.py': 'from django.db import models\nclass Book(models.Model):\n    title = models.CharField()\n',
      'api/shop/urls.py': "from django.urls import path\nfrom . import views\nurlpatterns = [path('all', views.all_books), path('new', views.new_book)]\n",
      'api/shop/views.py': 'from .models import Book\ndef all_books(request):\n    return Book.objects.all()\ndef new_book(request):\n    Book.objects.create(title=1)\n',
    })).toEqual(['ANY /all -read-> Book', 'ANY /new -write-> Book']);
    expect(arrows({
      'api/routes/api.php': "<?php\nRoute::get('/b', [BookController::class, 'index']);\nRoute::post('/b', [BookController::class, 'store']);\n",
      'api/app/BookController.php': '<?php\nclass BookController extends Controller {\n    public function index() {\n        return Book::all();\n    }\n    public function store() {\n        Book::create([]);\n    }\n}\n',
      'api/app/Book.php': '<?php\nclass Book extends Model {\n}\n',
    })).toEqual(['GET /b -read-> Book', 'POST /b -write-> Book']);
  });

  it('puts a renamed Prisma model on its real table', () => {
    const g = graphOf({
      'api/schema.prisma': 'model User {\n id Int @id\n @@map("people")\n}',
      'api/s.js': `${EXPRESS}app.get('/u', async (q, r) => r.json(await prisma.user.findMany()));`,
    });
    expect(g.nodes.filter((n) => n.lane === 'db').map((n) => n.label)).toEqual(['people']);
    expect(g.edges).toHaveLength(1);
  });
});

it('does not take storage buckets and buffers for tables', () => {
  const g = graphOf({ 'web/src/pages/Me.tsx': "import { supabase } from '../s';\nexport default function Me() { supabase.from('profiles').select(); supabase.storage.from('avatars').upload(); Buffer.from('abc'); return <p/>; }" });
  expect(g.nodes.filter((n) => n.lane === 'db').map((n) => n.label)).toEqual(['profiles']);
});

it('knows which of two Nest controllers a route belongs to, and handlers with short names', () => {
  expect(graphOf({ 'api/c.ts': "@Controller('a')\nexport class A {\n  @Get('x')\n  x() {\n  }\n}\n@Controller('b')\nexport class B {\n  @Get('y')\n  y() {\n  }\n}" }).nodes.map((n) => n.label)).toEqual(['/a/x', '/b/y']);
  expect(arrows({ 'api/s.js': `${EXPRESS}function up(q, r) { db.query('SELECT id FROM checks'); }\napp.get('/up', up);` })).toEqual(['GET /up -read-> checks']);
});

describe('screens', () => {
  const page = 'export default function P() { return <h1>Hi</h1>; }';

  it('an app without a router is one screen, with its data', () => {
    const app = { 'web/package.json': deps('react'), 'web/src/App.tsx': "import { load } from './api';\nexport default function App() { load(); return <h1>Todo</h1>; }", 'web/src/api.ts': "export const load = () => fetch('/api/todos');" };
    expect(screens(app)).toEqual(['App App.tsx']);
    expect(arrows(app)).toEqual(['App -read-> GET /api/todos']);
    expect(screens({ 'web/package.json': deps('vue'), 'web/src/App.vue': '<template><h1>Hi</h1></template>' })).toEqual(['App App.vue']);
    expect(screens({ 'web/package.json': deps('react-native'), 'web/App.tsx': page })).toEqual(['App App.tsx']);
    // With pages, App is only the frame around them. Without a UI library it is just a name.
    expect(screens({ 'web/package.json': deps('react'), 'web/src/App.tsx': page, 'web/src/pages/Home.tsx': page })).toEqual(['Home /Home']);
    expect(screens({ 'web/package.json': deps('express'), 'web/src/App.ts': page })).toEqual([]);
  });

  it('Expo Router', () => {
    expect(screens({
      'm/package.json': deps('expo', 'expo-router'), 'm/app/_layout.tsx': page, 'm/app/(tabs)/index.tsx': page, 'm/app/book/[id].tsx': page, 'm/app/+not-found.tsx': page,
      'm/app/users+api.ts': page, 'm/components/Card.tsx': page,
    })).toEqual(['Book detail /book/[id]', 'Home /']);
  });

  it('Remix and TanStack Router', () => {
    expect(screens({
      'w/package.json': deps('@remix-run/react'), 'w/app/root.tsx': page, 'w/app/routes/_index.tsx': page, 'w/app/routes/books.$id.tsx': page, 'w/app/routes/_auth.login.tsx': page,
      'w/app/routes/shop/route.tsx': page, 'w/app/routes/feed.ts': 'export const loader = () => 1;',
    })).toEqual(['Books detail /books/$id', 'Home /', 'Login /login', 'Shop /shop']);
    const route = (p: string) => `export const Route = createFileRoute('${p}')({ component: P });\nfunction P() { return <h1/>; }`;
    expect(screens({ 'w/package.json': deps('react'), 'w/src/routes/index.tsx': route('/'), 'w/src/routes/_app/books.$id.tsx': route('/_app/books/$id'), 'w/src/routes/__root.tsx': page })).toEqual(['Books detail /books/$id', 'Home /']);
  });

  it('lazy routes of Vue and Angular', () => {
    expect(screens({
      'w/package.json': deps('vue'), 'w/src/views/Home.vue': '<template/>', 'w/src/views/About.vue': '<template/>',
      'w/src/router.ts': "import Home from './views/Home.vue';\nexport default createRouter({ routes: [\n { path: '/', component: Home },\n { path: '/about', component: () => import('./views/About.vue') } ] });",
    })).toEqual(['About /about', 'Home /']);
    expect(screens({
      'w/package.json': deps('@angular/core'), 'w/src/books.component.ts': 'export class BooksComponent {}',
      'w/src/routes.ts': "export const routes = [{ path: 'books', loadComponent: () => import('./books.component').then((m) => m.BooksComponent) }];",
    }).map((s) => s.split(' ').at(-1))).toEqual(['/books']);
  });
});

describe('a barrel file that exports the whole app', () => {
  const N = 20;
  const files: Record<string, string> = { 'app/lib/all.dart': Array.from({ length: N }, (_, i) => `export 's${i}.dart';\nexport 'p${i}_page.dart';`).join('\n') + "\nexport 'repo.dart';\nexport 'repo_impl.dart';" };
  for (let i = 0; i < N; i++) {
    files[`app/lib/s${i}.dart`] = `import 'all.dart';\nclass S${i}Service {\n  Future load() async { return http.get(Uri.parse('/api/s${i}')); }\n}`;
    files[`app/lib/p${i}_page.dart`] = `import 'all.dart';\nclass P${i}Page extends StatelessWidget {\n  final service = S${i}Service();\n  Widget build(BuildContext context) { service.load(); return Scaffold(body: Text('${i}')); }\n}`;
  }
  // By a variable called after the class, and through an abstract class.
  files['app/lib/p1_page.dart'] = files['app/lib/p1_page.dart'].replace('final service = S1Service();', '').replace('service.load()', '_s1Service.load()');
  files['app/lib/repo.dart'] = "import 'all.dart';\nabstract class Repo {\n  Future load();\n}";
  files['app/lib/repo_impl.dart'] = "import 'all.dart';\nclass RepoImpl implements Repo {\n  Future load() async { return http.get(Uri.parse('/api/repo')); }\n}";
  files['app/lib/p2_page.dart'] = files['app/lib/p2_page.dart'].replace('final service = S2Service();', 'final Repo service;');
  it('does not link every screen with every route', () => {
    const calls = graphOf(files).edges.filter((e) => e.kind === 'call').map((e) => `${e.from.split('/').pop()} ${e.to.split('/').pop()}`).sort();
    expect(calls).toEqual(Array.from({ length: N }, (_, i) => `p${i}_page.dart ${i === 2 ? 'repo' : `s${i}`}`).sort());
  });
});

describe('routers with a short name', () => {
  const paths = (code: string) => extract(code, 'js').routes.map((r) => `${r.method} ${r.path}`);
  it('are found by the line that makes them', () => {
    for (const made of [
      "const express = require('express');\nconst r = express.Router();",
      "const r = require('express').Router();",
      "const r = require('express')();",
      "import { Router } from 'express';\nconst r: Router = Router({ mergeParams: true });",
      "import express, { type Router } from 'express';\nexport const r: express.Router = express.Router();",
      "import { Hono } from 'hono';\nconst r = new Hono<{ Bindings: Env }>();",
      "import Fastify from 'fastify';\nconst r = Fastify({ logger: true });",
      "const Router = require('@koa/router');\nlet r = new Router();",
    ]) expect(paths(`${made}\nr.get('/boats', list);\nr.post('/boats', add);`), made).toEqual(['GET /boats', 'POST /boats']);
  });
  it('are found with types in the call, and with their options as prefix (Fastify)', () => {
    expect(paths("import Fastify from 'fastify';\nconst r = Fastify();\nr.post<{ Body: Boat }>('/boats', { schema }, add);")).toEqual(['POST /boats']);
    expect(graphOf({
      's/i.ts': "import Fastify from 'fastify';\nimport boats from './boats';\nconst fastify = Fastify();\nfastify.register(boats, { prefix: '/boats' });",
      's/boats.ts': "import type { FastifyInstance } from 'fastify';\nexport default async function (fastify: FastifyInstance) {\n  fastify.get('/:id', one);\n}",
    }).nodes.map((n) => n.label)).toEqual(['/boats/:id']);
  });
  it('do not turn other objects of the file into routers', () => {
    expect(paths(`${EXPRESS}const r = express.Router();\nconst c = new Cache();\nconst files = express.static('x');\naxios.get('/a', {});\nc.get('/b', x);\nfiles.get('/c', x);\nR.get('/d', x);\nr.get('/e', x);`)).toEqual(['GET /e']);
  });
  it('get the prefix they are mounted under, and their table', () => {
    expect(arrows({
      'server/index.js': `${EXPRESS}app.use('/api/boats', require('./boats'));`,
      'server/boats.js': "const r = require('express').Router();\nr.get('/', async (req, res) => res.json(await pool.query('SELECT * FROM boats')));\nmodule.exports = r;",
      'schema.sql': 'CREATE TABLE boats (id int);',
    })).toEqual(['GET /api/boats -read-> boats']);
  });
});

describe('pages that only hand on a screen, and RTK Query', () => {
  const API = `import { createApi } from '@reduxjs/toolkit/query/react';
export const api = createApi({
  baseQuery,
  endpoints: (build) => ({
    getMe: build.query<User, void>({ query: () => '/users/me', providesTags: ['Me'] }),
    listBoats: build.infiniteQuery<Page<Boat>, { q: string }, () => void>({
      query: ({ pageParam }) => ({ url: 'boats', params: { query: pageParam } }),
    }),
    getBoat: build.query<Boat, string>({ query: (id) => \`/boats/\${encodeURIComponent(id)}\` }),
    setSaved: build.mutation<void, { id: string; saved: boolean }>({
      query: ({ id, saved }) => ({ url: \`/saved/\${id}\`, method: saved ? 'PUT' : 'DELETE' }),
    }),
    unused: build.mutation({ query: (body) => ({ url: '/unused', method: 'POST', body }) }),
  }),
});
export const { useGetMeQuery, useListBoatsInfiniteQuery, useLazyGetBoatQuery, useSetSavedMutation } = api;`;
  const files = {
    'm/package.json': '{"dependencies":{"expo":"1","expo-router":"1"}}',
    'm/src/api/config.ts': "export const API_BASE_URL = (process.env.EXPO_PUBLIC_API_URL || 'https://api.boats.com/v1').replace(/x/, '');",
    'm/src/api/boats.ts': API,
    'm/src/app/me.tsx': "export { default } from '@/screens/Me';",
    'm/src/app/boats.tsx': "import BoatsScreen from '@/screens/BoatsScreen';\nexport default BoatsScreen;",
    'm/src/app/other.tsx': "export { OtherScreen as default } from '@/screens';",
    'm/src/app/parts.tsx': "export { default as Part } from '@/screens/Me';",
    'm/src/screens/index.ts': "export * from './OtherScreen';",
    'm/src/screens/OtherScreen.tsx': "import { useSetSavedMutation } from '@/api/boats';\nexport function OtherScreen() { const [save] = useSetSavedMutation(); return <Text>Other</Text>; }",
    'm/src/screens/Me/index.tsx': "import { useGetMeQuery } from '@/api/boats';\nexport default function Me() { const me = useGetMeQuery(); return <Button title=\"Go\" onPress={() => router.push({ pathname: '/boats', params: {} })} />; }",
    'm/src/screens/BoatsScreen.tsx': "import { useListBoatsInfiniteQuery, useLazyGetBoatQuery } from '@/api/boats';\nexport default function BoatsScreen() { useListBoatsInfiniteQuery(); useLazyGetBoatQuery(); return <Text>Boats</Text>; }",
  };

  it('draws each page once, with the calls and links of its screen only', () => {
    const g = graphOf(files);
    const name = new Map(g.nodes.map((n) => [n.id, `${n.method ? `${n.method} ` : ''}${n.label}`]));
    expect(g.nodes.filter((n) => n.lane === 'fe').map((n) => `${n.sub} ${n.file}`).sort()).toEqual([
      '/boats m/src/screens/BoatsScreen.tsx', '/me m/src/screens/Me/index.tsx', '/other m/src/screens/OtherScreen.tsx',
    ]);
    expect(g.edges.map((e) => `${name.get(e.from)} ${e.op} ${name.get(e.to)}`).sort()).toEqual([
      'Boats read GET /boats', 'Boats read GET /boats/:id', 'Me read Boats', 'Me read GET /users/me', 'Other write DELETE /saved/:id', 'Other write PUT /saved/:id',
    ]);
    expect(g.api).toEqual({ host: 'api.boats.com' });
  });

  it('shows the screen when Claude edits its file', () => {
    const edit = { id: '1', phase: 'end' as const, action: 'edit' as const, file: 'm/src/screens/Me/index.tsx', before: 'a', after: 'b', ok: true };
    expect(closeUpOf(graphOf(files), [edit])).toMatchObject({ changed: ['fe:m/src/app/me.tsx'], files: [] });
  });
});

describe('found by trying the common stacks', () => {
  const P = 'export default function P() { return <h1>Hi</h1>; }';
  const routesOf = (files: Record<string, string>) => graphOf(files).nodes.filter((n) => n.lane === 'be').map((n) => `${n.method} ${n.label}`).sort();

  it('a project folder called app or pages is no router', () => {
    const expo = { 'dev/app/package.json': deps('expo', 'expo-router'), 'dev/app/app/index.tsx': P, 'dev/app/src/login/Login.tsx': P, 'dev/app/src/components/app/Logo.tsx': P };
    expect(screens(expo)).toEqual(['Home /']);
    expect(screens({ 'mono/package.json': deps('expo-router'), 'mono/apps/phone/src/app/me.tsx': P })).toEqual(['Me /me']);
    const next = { 'dev/pages/package.json': deps('next'), 'dev/pages/pages/index.tsx': P, 'dev/pages/src/Foo.tsx': P, 'dev/pages/pages/api/x.ts': 'export default function h() {}' };
    expect(screens(next)).toEqual(['Home /']);
    expect(routesOf(next)).toEqual(['ANY /api/x']);
    expect(routesOf({ 'dev/app/package.json': deps('next'), 'dev/app/src/app/api/boats/route.ts': 'export async function GET() {}' })).toEqual(['GET /api/boats']);
  });

  it('a hook or helper next to the pages is no screen', () => {
    expect(screens({ 'w/package.json': deps('react'), 'w/src/pages/Login.tsx': P, 'w/src/pages/login/useLogin.ts': 'export const useLogin = () => 1;', 'w/src/pages/login/util.js': 'export const a = 1;', 'w/src/pages/Old.js': P })).toEqual(['Login /Login', 'Old /Old']);
  });

  it('a path glued together with + goes to the route of the whole path', () => {
    const api = `${EXPRESS}app.get('/boats', a);\napp.get('/boats/:id', a);\napp.delete('/boats/:id/photos', a);`;
    const go = (body: string) => arrows({ 'api/s.js': api, 'web/package.json': deps('react'), 'web/src/pages/Boat.tsx': `export default function Boat() { ${body} }` });
    expect(go("api.get('/boats/' + id);")).toEqual(['Boat -read-> GET /boats/:id']);
    expect(go("api.delete('/boats/' + boat.id.toString() + '/photos', { a: 1 });")).toEqual(['Boat -write-> DELETE /boats/:id/photos']);
    expect(go("fetch('/boats/' + encodeURIComponent(id), { method: 'GET' });")).toEqual(['Boat -read-> GET /boats/:id']);
    expect(go("const url = '/boats/' + id;\napi.get(url);")).toEqual(['Boat -read-> GET /boats/:id']);
    expect(go("axios({ url: '/boats/' + id, method: 'get' });")).toEqual(['Boat -read-> GET /boats/:id']);
    for (const list of ["'/boats?q=' + q", "'/boats' + query", "'/boats'", "API + '/boats'"]) expect(go(`api.get(${list});`), list).toEqual(['Boat -read-> GET /boats']);
  });

  it('RTK Query: a path glued together with +', () => {
    const src = "export const api = createApi({ endpoints: (b) => ({ one: b.query({ query: (id) => '/boats/' + id + '/log' }), del: b.mutation({ query: (id) => ({ url: 'boats/' + id, method: 'DELETE' }) }) }) });";
    expect(extract(src, 'js').calls.map((c) => c.url.text!.replace(/\$\{\w*\}/g, '*'))).toEqual(['/boats/*/log', '/boats/*']);
  });

  it('a call on an axios instance needs no slash in front', () => {
    const files = (body: string) => ({ 'api/s.js': `${EXPRESS}app.get('/boats', a);`, 'web/package.json': deps('react'), 'web/src/pages/Boats.tsx': `export default function Boats() { ${body} }` });
    expect(arrows(files("api.get('boats');"))).toEqual(['Boats -read-> GET /boats']);
    expect(arrows(files("cache.get('boats'); configService.get('boats'); redisClient.get('boats'); new FormData().get('boats');"))).toEqual([]);
    // The first text here is a question, not an address.
    expect(extract("api.post('code' in payload ? '/reset/code' : '/reset', payload);", 'js').calls).toEqual([]);
  });

  it('a name like toString does not stop the scan', () => {
    expect(routesOf({ 'api/s.js': `${EXPRESS}app.use('/x', foo.toString());\napp.use('/y', bar.constructor);\napp.use('/w', __proto__);\napp.get('/z', a);` })).toEqual(['GET /z']);
    expect(extract("const COL = { constructor: 'a', toString: 'b' };", 'js').constants).toMatchObject({ 'COL.toString': 'b' });
  });
});

describe('prefixes of routers', () => {
  const ROUTER = "import { Router } from 'express';\nconst router = Router();\n";
  const nodes = (files: Record<string, string>) => graphOf(files).nodes.filter((n) => n.lane === 'be').map((n) => `${n.method} ${n.label}`).sort();

  it('two routers in one file', () => {
    expect(arrows({
      's/index.js': `${EXPRESS}const users = express.Router();\nconst boats = express.Router();\nusers.get('/list', (q, r) => { pool.query('SELECT id FROM users'); });\nboats.get('/list', (q, r) => { pool.query('SELECT id FROM boats'); });\napp.use('/users', users);\napp.use('/boats', boats);`,
    })).toEqual(['GET /boats/list -read-> boats', 'GET /users/list -read-> users']);
  });

  it('a router in a router, and routers from one index file', () => {
    expect(nodes({
      's/app.ts': "import express from 'express';\nimport routes from './routes';\nconst app = express();\napp.use('/api/v1', routes);",
      's/routes/index.ts': `import users from './users';\nimport boats from './boats';\n${ROUTER}router.use('/users', auth, users);\nrouter.use(boats);\nexport default router;`,
      's/routes/users.ts': `${ROUTER}router.get('/:id', a);\nexport default router;`,
      's/routes/boats.ts': `${ROUTER}router.get('/boats', a);\nexport default router;`,
    })).toEqual(['GET /api/v1/boats', 'GET /api/v1/users/:id']);
    for (const index of ["export { default as userRoutes } from './users';\nexport { default as boatRoutes } from './boats';", "import userRoutes from './users';\nimport boatRoutes from './boats';\nexport { userRoutes, boatRoutes };"]) {
      expect(nodes({
        's/app.ts': "import express from 'express';\nimport { userRoutes, boatRoutes } from './routes';\nconst app = express();\napp.use('/users', userRoutes);\napp.use('/boats', boatRoutes);",
        's/routes/index.ts': index,
        's/routes/users.ts': `${ROUTER}router.get('/', a);\nexport default router;`,
        's/routes/boats.ts': `${ROUTER}router.get('/', a);\nexport default router;`,
      })).toEqual(['GET /boats', 'GET /users']);
    }
  });

  it('routers that mount each other do not hang', () => {
    expect(nodes({
      's/a.ts': `import b from './b';\n${ROUTER}router.use('/b', b);\nrouter.get('/x', h);\nexport default router;`,
      's/b.ts': `import a from './a';\n${ROUTER}router.use('/a', a);\nrouter.get('/y', h);\nexport default router;`,
    })).toHaveLength(2);
  });

  it('FastAPI: routers in routers, brackets in the arguments, names with "as"', () => {
    expect(nodes({
      'a/main.py': "from fastapi import FastAPI, APIRouter\nfrom app.api import router as api_router\nlocal = APIRouter(dependencies=[Depends(get_db)], prefix='/local')\n@local.get('/x')\ndef x():\n    pass\napp = FastAPI()\napp.include_router(api_router, dependencies=[Depends(a)], prefix='/api')\napp.include_router(local)\n",
      'a/app/api.py': "from fastapi import APIRouter\nfrom app.routers import users, boats\nrouter = APIRouter()\nrouter.include_router(users.router, prefix='/users')\nrouter.include_router(boats.router)\n@router.get('/ping')\ndef ping():\n    pass\n",
      'a/app/routers/users.py': "router = APIRouter()\n@router.get('/{id}')\ndef one(id):\n    pass\n",
      'a/app/routers/boats.py': "router = APIRouter(prefix='/boats')\n@router.get('/')\ndef all():\n    pass\n",
    })).toEqual(['GET /api/boats', 'GET /api/ping', 'GET /api/users/:id', 'GET /local/x']);
  });

  it('Flask: blueprints, and a route for several methods', () => {
    const files = {
      'a/app.py': "from views.users import bp as users_bp\nfrom views.boats import boats\napp = Flask(__name__)\napp.register_blueprint(users_bp, url_prefix='/users')\napp.register_blueprint(boats, url_prefix='/v2/boats')\n@app.route('/login', methods=['GET', 'POST'])\ndef login():\n    pass\n@app.route(\n    '/out',\n    methods=['POST'],\n)\ndef out():\n    pass\n",
      'a/views/users.py': "bp = Blueprint('users', __name__)\n@bp.route('/<int:id>')\ndef show(id):\n    pass\n",
      'a/views/boats.py': "boats = Blueprint('boats', __name__, url_prefix='/boats')\n@boats.route('/')\ndef index():\n    pass\n",
    };
    expect(nodes(files)).toEqual(['ANY /login', 'GET /users/:id', 'GET /v2/boats', 'POST /out']);
    expect(arrows({ ...files, 'web/package.json': deps('react'), 'web/src/pages/Login.tsx': "export default function Login() { api.post('/login', {}); }" })).toEqual(['Login -write-> ANY /login']);
  });

  it('Django: include, regex paths, class based views and viewsets', () => {
    expect(arrows({
      'a/proj/urls.py': "from django.urls import path, include\nurlpatterns = [\n  path('api/shop/', include('shop.urls')),\n  path('api/users/', include(('users.urls', 'users'))),\n]\n",
      'a/shop/urls.py': "from . import views\nrouter = DefaultRouter()\nrouter.register(r'authors', views.AuthorViewSet)\nurlpatterns = [path('books/', views.BookList.as_view()), path('books/<int:pk>/', views.detail), path('', include(router.urls))]\n",
      'a/shop/views.py': 'from .models import Book, Author\nclass BookList(ListAPIView):\n    def get(self, request):\n        return Book.objects.filter(a=1)\nclass AuthorViewSet(ModelViewSet):\n    queryset = Author.objects.all()\ndef detail(request, pk):\n    return Book.objects.get(pk=pk)\n',
      'a/shop/models.py': 'class Book(models.Model):\n    t = models.CharField()\nclass Author(models.Model):\n    t = models.CharField()\n',
      'a/users/urls.py': "from shop.models import Author\nurlpatterns = [re_path(r'^x/(?P<id>\\d+)/$', me)]\ndef me(request):\n    return Author.objects.get(a=1)\n",
    })).toEqual(['ANY /api/shop/authors -read-> Author', 'ANY /api/shop/authors/:id -read-> Author', 'ANY /api/shop/books -read-> Book', 'ANY /api/shop/books/:id -read-> Book', 'ANY /api/users/x/:id -read-> Author']);
  });
});

it('NestJS with TypeORM or Mongoose: what goes through an injected repository', () => {
  const controller = "import { S } from './s';\n@Controller('users')\nexport class C {\n  constructor(private readonly s: S) {}\n  @Get()\n  all() {\n    return this.s.all();\n  }\n  @Post()\n  async add(@Body() dto: Dto) {\n    return this.s.add(dto);\n  }\n  @Get('ping')\n  ping() {\n    return this.s.ping();\n  }\n}\n";
  const want = ['GET /users -read-> User', 'POST /users -write-> User'];
  const service = (type: string, how: string) => `import { User } from './user';\n@Injectable()\nexport class S {\n  constructor(${how} private readonly repo: ${type}) {}\n  all() {\n    return this.repo.find();\n  }\n  async add(dto) {\n    return this.repo\n      .create(dto);\n  }\n  ping() {\n    return 1;\n  }\n}\n`;
  const typeorm = { 'a/c.ts': controller, 'a/s.ts': service('Repository<User>', '@InjectRepository(User)'), 'a/user.ts': "@Entity()\nexport class User {\n  @Column()\n  name: string;\n}" };
  expect(arrows(typeorm)).toEqual(want);
  expect(graphOf(typeorm).nodes.find((n) => n.lane === 'db')?.columns).toEqual([{ name: 'name', type: 'string' }]);
  expect(arrows({ ...typeorm, 'a/user.ts': "@Entity('people')\nexport class User {\n}" })).toEqual(want.map((w) => w.replace('User', 'people')));
  expect(arrows({ 'a/c.ts': controller, 'a/s.ts': service('Model<UserDocument>', '@InjectModel(User.name)'), 'a/user.ts': "import { Schema } from '@nestjs/mongoose';\n@Schema({ timestamps: true })\nexport class User {\n}" })).toEqual(want);
});

it('Next.js route handlers that are exported under another name', () => {
  const g = graphOf({ 'w/package.json': deps('next'), 'w/app/api/trpc/route.ts': 'const handler = () => prisma.boat.findMany();\nexport { handler as GET, handler as POST };', 'w/app/api/auth/[...nextauth]/route.ts': 'export const { GET, POST } = handlers;' });
  expect(g.nodes.filter((n) => n.lane === 'be').map((n) => `${n.method} ${n.label}`).sort()).toEqual(['GET /api/auth/:id', 'GET /api/trpc', 'POST /api/auth/:id', 'POST /api/trpc']);
  expect(g.edges).toHaveLength(2);
});

describe('addresses and nested routes', () => {
  const page = (body = '') => `export default function P() { ${body}; return <h1>Hi</h1>; }`;

  it('a template in a template is read to its end', () => {
    const go = (body: string) => arrows({ 'api/s.js': `${EXPRESS}app.get('/boats', a);\napp.get('/boats/:id', a);\napp.get('/boats/:id/log', a);`, 'web/package.json': deps('react'), 'web/src/pages/Boat.tsx': page(body) });
    expect(go("fetch(`/boats${q ? `?q=${q}` : ''}`)")).toEqual(['Boat -read-> GET /boats']);
    expect(go('api.get(`/boats/${ids.map((i) => `${i}`).join()}/log`)')).toEqual(['Boat -read-> GET /boats/:id/log']);
    expect(go('api.get(`/boats/${pick({ id })}?a=${b}`)')).toEqual(['Boat -read-> GET /boats/:id']);
  });

  it('a link glued together with + leads to the page of the whole path', () => {
    const app = (body: string) => ({ 'm/package.json': deps('expo-router'), 'm/app/index.tsx': page(body), 'm/app/boats/index.tsx': page(), 'm/app/boats/[id].tsx': page() });
    for (const body of ["router.push('/boats/' + id)", "router.push({ pathname: '/boats/' + id })", "x = <Link href={'/boats/' + id} />"]) expect(arrows(app(body)), body).toEqual(['Home -read-> Boats detail']);
    expect(arrows(app("router.push('/boats')"))).toEqual(['Home -read-> Boats']);
  });

  const files = { 'w/package.json': deps('react'), 'w/src/Home.tsx': page("nav('/admin/users')").replace('P() {', 'P() { const nav = useNavigate();'), 'w/src/Shell.tsx': page(), 'w/src/Stats.tsx': page("navigate('/')"), 'w/src/Users.tsx': page("navigate('/admin')") };
  const imports = "import Home from './Home';\nimport Shell from './Shell';\nimport Stats from './Stats';\nimport Users from './Users';\n";
  // Under /admin one sees the index page, in its shell.
  const want = { screens: ['Home /', 'Shell /admin', 'Stats /admin', 'Users /admin/users'], arrows: ['Home -read-> Users', 'Stats -read-> Home', 'Users -read-> Stats'] };

  it('React Router: nested <Route>', () => {
    const app = { ...files, 'w/src/App.tsx': `${imports}export default () => <Routes><Route path="/admin" element={<Shell/>}><Route index element={<Stats/>}/><Route path="users" element={<Users a={1 > 2}/>}/></Route><Route path="/" element={<Home/>}/></Routes>;` };
    expect({ screens: screens(app), arrows: arrows(app) }).toEqual(want);
  });

  it('React Router: nested objects', () => {
    const app = { ...files, 'w/src/router.tsx': `${imports}export const router = createBrowserRouter([{ path: '/admin', element: <Shell/>, children: [{ index: true, element: <Stats/> }, { path: 'users', element: <Users/> }] }, { path: '/', element: <Home/> }]);` };
    expect({ screens: screens(app), arrows: arrows(app) }).toEqual(want);
  });

  it('go_router: routes in routes, and names', () => {
    const widget = (name: string, body = '') => `class ${name} extends StatelessWidget {\n  Widget build(BuildContext context) {\n    ${body}\n  }\n}`;
    const app = {
      'f/lib/router.dart': "final r = GoRouter(routes: [GoRoute(path: '/', builder: (context, state) => const APage(), routes: [GoRoute(path: 'b/:id', name: 'bee', builder: (c, s) => BPage(id: 1)), GoRoute(path: 'c', builder: (c, s) => CPage())])]);",
      'f/lib/a_page.dart': widget('APage', "context.push('/b/' + id);"), 'f/lib/b_page.dart': widget('BPage', "context.go('/c');"), 'f/lib/c_page.dart': widget('CPage', "context.goNamed('bee');"),
    };
    expect(screens(app)).toEqual(['A /', 'B /b/:id', 'C /c']);
    expect(arrows(app)).toEqual(['A -read-> B', 'B -read-> C', 'C -read-> B']);
  });

  it('Flutter: a file upload is a call', () => {
    expect(extract("class Api {\n  send() async {\n    final r = http.MultipartRequest('POST', Uri.parse('$base/upload/' + id));\n  }\n}", 'dart').calls.map((c) => [c.method, c.url.text])).toEqual([['POST', '$base/upload/${x}']]);
  });
});

it('Prisma under another name, but only for models of the schema', () => {
  expect(arrows({
    'w/package.json': deps('next'), 'w/schema.prisma': 'model Boat {\n id Int @id\n}\nmodel CrewMember {\n id Int\n}',
    'w/app/api/x/route.ts': "import { db } from '@/lib/db';\nexport async function GET() { return db.boat.findMany(); }\nexport async function POST() { await db.$transaction(async (tx) => { await tx.crewMember.create({}); }); await db.settings.update({}); }",
  })).toEqual(['GET /api/x -read-> Boat', 'POST /api/x -write-> CrewMember']);
});

it('tags that never end take no time', () => {
  const start = performance.now();
  extract('<Route path="a" '.repeat(20_000), 'js');
  expect(performance.now() - start).toBeLessThan(4000); // about 0.3 s; it was 8 s when every tag was searched to the end of the file
});
