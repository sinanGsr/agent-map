import { describe, expect, it } from 'vitest';
import type { FlowGraph, FlowNode, WireItem } from '../src/shared/flow';
import { freshItems, nodesTouched, sharedBy, targetOf } from '../webview/flow/agentTarget';

const LOGIN: WireItem[] = [
  { kind: 'title', label: 'Login' }, { kind: 'input', label: 'Email' }, { kind: 'input', label: 'Password' },
  { kind: 'button', label: 'Log in' }, { kind: 'button', label: 'Cancel' },
];
const node = (id: string, file: string, more: Partial<FlowNode> = {}): FlowNode => ({ id, lane: 'fe', kind: 'screen', label: id, sub: '', group: 'g', file, line: 1, ...more });
const route = (id: string, line: number) => node(id, 'api/bookings.js', { lane: 'be', kind: 'endpoint', line });
const nodes = [
  node('login', 'app/Login.tsx', { wire: LOGIN }), node('flutter', 'app/login.dart', { wire: LOGIN }), node('home', 'app/Home.tsx'),
  route('list', 10), route('create', 30), route('cancel', 60),
  node('users', 'db/schema.sql', { lane: 'db', kind: 'table', line: 1 }), node('trips', 'db/schema.sql', { lane: 'db', kind: 'table', line: 20 }),
  ...[1, 2, 3, 4, 5].map((i) => node(`s${i}`, `app/S${i}.tsx`)),
];
const graph: FlowGraph = {
  roots: [], nodes, edges: [], fileCount: 0, ownerIds: nodes.map((n) => n.id),
  owners: { 'app/LoginForm.tsx': [0], 'app/theme.ts': [0, 1, 2, 3, 4, 5, 6, 7], 'app/Two.tsx': [2, 0], 'app/Login.tsx': [0] },
};
const edit = (before: string, after: string, file = 'app/Login.tsx') => targetOf(graph, { id: '1', phase: 'start', action: 'edit', file, before, after });

describe('which node', () => {
  it('finds screens by file and by owners, and leaves shared files alone', () => {
    expect(nodesTouched(graph, 'app/Login.tsx')).toEqual(['login']);
    expect(nodesTouched(graph, 'app/LoginForm.tsx')).toEqual(['login']);
    expect(nodesTouched(graph, 'app/theme.ts')).toEqual([]);
    expect(sharedBy(graph, 'app/theme.ts')).toBe(8);
    expect(targetOf(graph, { id: '1', phase: 'start', action: 'read', file: 'README.md' }).nodes).toEqual([]);
  });
  it('tells routes and tables of one file apart by line', () => {
    const at = (file: string, line?: number) => targetOf(graph, { id: '1', phase: 'start', action: 'edit', file, line }).nodes;
    expect(at('api/bookings.js', 45)).toEqual(['create']);
    expect(at('api/bookings.js', 60)).toEqual(['cancel']);
    expect(at('api/bookings.js', 3)).toEqual(['list', 'create', 'cancel']);
    expect(at('api/bookings.js')).toEqual(['list', 'create', 'cancel']);
    expect(at('db/schema.sql', 25)).toEqual(['trips']);
  });
});

describe('which table', () => {
  const at = (file: string, after: string, before = '') => targetOf(graph, { id: '1', phase: 'start', action: 'edit', file, before, after }).nodes;
  it('a migration is on no card, but names its table', () => {
    for (const sql of ['ALTER TABLE users ADD COLUMN phone text;', 'alter table if exists only "public"."Users" add phone text', 'CREATE TABLE IF NOT EXISTS `users` (id int)', 'DROP TABLE [dbo].[users]']) {
      expect(at('db/2.sql', sql), sql).toEqual(['users']);
    }
    for (const js of ["knex.schema.alterTable('users', (t) => {})", "knex.schema\n  .table('users', (t) => {})", "queryInterface.addColumn('users', 'phone')", 'q.query("ALTER TABLE \\"users\\" ADD phone text")', "export const users = pgTable('users', {})"]) {
      expect(at('db/2.ts', js), js).toEqual(['users']);
    }
    expect(at('db/2.py', "op.add_column('users', sa.Column('phone'))")).toEqual(['users']);
    expect(at('db/user.py', "class User(Base):\n    __tablename__ = 'users'")).toEqual(['users']);
    expect(at('db/2.rb', 'add_column :users, :phone, :string')).toEqual(['users']);
    expect(at('db/2.php', "Schema::table('users', function () {})")).toEqual(['users']);
  });
  it('Prisma models, also with another table name', () => {
    expect(at('db/schema.prisma', 'model Users {\n  phone String\n}')).toEqual(['users']);
    expect(at('db/schema.prisma', 'model Journey {\n  id Int\n  @@map("trips")\n}')).toEqual(['trips']);
  });
  it('a query, a comment, a test and a similar name are no change of the table', () => {
    for (const sql of ['SELECT * FROM users', 'UPDATE users SET phone = 1', '-- ALTER TABLE users ADD phone text', 'ALTER TABLE users_old ADD x int', 'CREATE INDEX i ON users (phone)']) {
      expect(at('db/2.sql', sql), sql).toEqual([]);
    }
    expect(at('db/q.ts', "db.table('users').where({ id })")).toEqual([]);
    expect(at('README.md', 'ALTER TABLE users ADD phone text')).toEqual([]);
    expect(at('test/db.ts', 'run(`CREATE TABLE users (id int)`)')).toEqual([]);
  });
  it('only the table that differs, and never the neighbour of a new one', () => {
    const users = 'CREATE TABLE users (id int);';
    expect(at('db/schema.sql', `${users}\nCREATE TABLE trips (id int, day date);`, `${users}\nCREATE TABLE trips (id int);`)).toEqual(['trips']);
    expect(at('db/schema.sql', `${users}\nCREATE TABLE photos (id int);`, users)).toEqual([]);
  });
  it('a route that creates its table itself is still the route', () => {
    expect(at('api/bookings.js', 'db.exec(`CREATE TABLE users (id int)`)')).toEqual(['list', 'create', 'cancel']);
  });
});

describe('which piece', () => {
  it('a renamed button, with its new text', () => {
    expect(edit('<Button onClick={x}>Cancel</Button>', '<Button onClick={x}>Cancel booking</Button>')).toMatchObject({ item: 4, typed: 'Cancel booking' });
  });
  it('a field in Flutter', () => {
    expect(edit("TextField(decoration: InputDecoration(labelText: 'Email'))", "TextField(decoration: InputDecoration(labelText: 'Your email'))", 'app/login.dart')).toMatchObject({ item: 1, typed: 'Your email' });
  });
  it('a style change inside a button', () => {
    expect(edit('<h1>Login</h1>\n<Button\n  color="blue"\n>Cancel</Button>', '<h1>Login</h1>\n<Button\n  color="red"\n>Cancel</Button>').item).toBe(4);
  });
  it('a change next to a title is not a change of the title', () => {
    expect(edit('<h1>Login</h1>\n<Spacer size={1} />', '<h1>Login</h1>\n<Spacer size={2} />').item).toBeUndefined();
  });
  it('something new is named, but not pointed at', () => {
    const t = edit('<h1>Login</h1>', '<h1>Login</h1>\n<Button>Register</Button>');
    expect(t.item).toBeUndefined();
    expect(t.piece).toEqual({ kind: 'button', label: 'Register', adding: true });
  });
  it('a small piece of code with the words of the screen', () => {
    expect(edit("placeholder: 'Password',", "placeholder: 'Secret',").item).toBe(2);
    expect(edit("color: 'red',", "color: 'blue',").item).toBeUndefined();
  });
  it('not sure: the card', () => {
    expect(edit('<input />', '<input required />').item).toBeUndefined(); // two fields on the screen
    expect(edit('const a = 1;', 'const a = 2;')).toEqual({ nodes: ['login'] });
    expect(edit('', '').item).toBeUndefined();
    expect(edit('<Button', '<Butt').nodes).toEqual(['login']); // clipped in the middle
  });
  it('a component on several screens: the one that shows the piece', () => {
    expect(edit('<Button>Cancel</Button>', '<Button>Stop</Button>', 'app/Two.tsx')).toMatchObject({ item: 4, nodes: ['login', 'home'] });
  });
});

describe('freshItems', () => {
  it('finds new and changed pieces only', () => {
    expect(freshItems(LOGIN, LOGIN)).toEqual([]);
    expect(freshItems(LOGIN, [LOGIN[0], { kind: 'text', label: 'Hi' }, ...LOGIN.slice(1)])).toEqual([1]);
    expect(freshItems(LOGIN, [...LOGIN.slice(0, 4), { kind: 'button', label: 'Stop' }])).toEqual([4]);
    expect(freshItems(LOGIN, LOGIN.slice(1))).toEqual([]);
    expect(freshItems([], LOGIN.slice(0, 2))).toEqual([0, 1]);
  });
});

describe('a new route', () => {
  const be = (id: string, kind: 'endpoint' | 'missing', method: string, label: string, line = 0): FlowNode =>
    node(id, kind === 'missing' ? '' : 'api/users.js', { lane: 'be', kind, method, label, line });
  const list = [be('get', 'endpoint', 'GET', '/api/users/:id', 5), be('delete', 'endpoint', 'DELETE', '/api/users/:id', 10), be('put?', 'missing', 'PUT', '/api/users/:id'), be('boat?', 'missing', 'PUT', '/api/boats/:id')];
  const g: FlowGraph = { ...graph, nodes: list, owners: {}, ownerIds: [] };
  // The old text is the route it is put in front of, so the line is that of the neighbour.
  const add = (added: string, file = 'api/users.js') =>
    targetOf(g, { id: '1', phase: 'start', action: 'edit', file, line: 10, before: "router.delete('/:id', x);", after: `${added}\nrouter.delete('/:id', x);` }).nodes;

  it('is the call that waited for it, not the route next to it', () => {
    expect(add("router.put('/:userId', save);")).toEqual(['put?']);
  });
  it('can be any of the file when the map does not know it yet', () => {
    expect(add("router.patch('/:id/photo', save);")).toEqual(['get', 'delete']);
  });
  it('is found in a new file only by its full path, and a call is no route', () => {
    expect(add("router.put('/:id', save);", 'api/new.js')).toEqual([]);
    expect(add("router.put('/boats/:id', save);", 'api/new.js')).toEqual([]);
    expect(add("router.put('/api/boats/:id', save);", 'api/new.js')).toEqual(['boat?']);
    expect(add("api.put('/api/boats/:id', data);", 'web/api.js')).toEqual([]);
  });
  it('is read in other frameworks too', () => {
    for (const text of ["userRoutes.put('/:id', x);", "@Put(':id')\nsave() {}", "@bp.route('/<id>', methods=['PUT'])", 'r.PUT("/:id", save)', "Route::put('/{id}', x);", '@PutMapping("/{id}")'])
      expect(add(text), text).toEqual(['put?']);
  });
  it('is not seen in a cache, a client or a setting', () => {
    for (const text of ['r.get("users")', "app.get('env')", '@PUT("users/{id}")']) expect(add(text), text).toEqual(['delete']);
  });
  it('needs the whole path to be the same', () => {
    const only = { ...g, nodes: [be('deep', 'endpoint', 'GET', '/users/:id/posts/:post', 5), be('orders', 'missing', 'PUT', '/api/v1/orders/:id'), be('v1', 'endpoint', 'GET', '/api/v1/users/:id', 5)] };
    const at = (file: string, after: string) => targetOf({ ...only, nodes: only.nodes.map((n) => (n.id === 'v1' ? { ...n, file: 'api/v1.js' } : n)) }, { id: '1', phase: 'start', action: 'edit', file, before: 'x', after });
    expect(at('api/v1.js', "router.put('/:id', x);").certain).toBeUndefined();
    expect(at('api/users.js', "router.get('/', x);").certain).toBeUndefined();
  });
  it('that is renamed has its old card', () => {
    expect(targetOf(g, { id: '1', phase: 'start', action: 'edit', file: 'api/users.js', line: 5, before: "router.delete('/:id', x);", after: "router.delete('/:id/all', x);" }).nodes).toEqual(['delete']);
  });
  it('is not taken for new when the old text was cut off', () => {
    const long = 'x'.repeat(2000);
    expect(targetOf(g, { id: '1', phase: 'start', action: 'edit', file: 'api/users.js', line: 6, before: long, after: "y\nrouter.put('/:id', x);" }).nodes).not.toContain('delete');
  });
  it('changes nothing for an edit inside a route', () => {
    expect(targetOf(g, { id: '1', phase: 'start', action: 'edit', file: 'api/users.js', line: 12, before: 'a', after: 'b' }).nodes).toEqual(['delete']);
  });
});
