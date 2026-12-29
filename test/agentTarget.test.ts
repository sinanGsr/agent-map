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
