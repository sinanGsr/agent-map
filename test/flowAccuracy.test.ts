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
