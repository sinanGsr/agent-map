import { describe, expect, it } from 'vitest';
import { applyAiLinks } from '../src/flow/link';
import { assignTableGroups, wordsOf } from '../src/flow/tableGroups';
import type { FlowEdge, FlowGraph, FlowNode } from '../src/shared/flow';

const table = (label: string, sub = 'SQL'): FlowNode => ({ id: `db:${label.toLowerCase()}`, lane: 'db', kind: 'table', label, sub, group: '', file: 'a/schema.sql', line: 1 });
const uses = (from: string, ...labels: string[]): FlowEdge[] =>
  labels.map((l) => ({ from, to: `db:${l.toLowerCase()}`, kind: 'data', op: 'read', source: 'code', file: 'a/x.ts', line: 1 }));

/** Table name -> its group. */
function groupsOf(names: string[], edges: FlowEdge[] = []): Record<string, string> {
  const nodes = names.map((n) => table(n));
  assignTableGroups(nodes, edges);
  return Object.fromEntries(nodes.map((n) => [n.label, n.group]));
}

const SHOP = ['users', 'user_settings', 'sessions', 'refresh_tokens', 'payments', 'pendingPayments', 'invoices', 'bookings', 'booking_guests', 'chats', 'messages', 'posts', 'comments', 'cities', 'locations'];

describe('wordsOf', () => {
  it('reads every way to write a table name', () => {
    expect(wordsOf('public.user_bookings')).toEqual(['user', 'booking']);
    expect(wordsOf('UserBookings')).toEqual(['user', 'booking']);
    expect(wordsOf('categories')).toEqual(['category']);
    expect(wordsOf('order_statuses')[0]).toBe('order');
    expect(wordsOf('addresses')).toEqual(['address']);
    expect(wordsOf('business')).toEqual(['business']);
    expect(wordsOf('public.')).toEqual(['public']);
  });
});

describe('assignTableGroups', () => {
  it('keeps few tables together per engine', () => {
    const nodes = [table('users'), table('payments'), table('chats', 'Firestore')];
    assignTableGroups(nodes, []);
    expect(nodes.map((n) => n.group)).toEqual(['SQL', 'SQL', 'Firestore']);
  });

  it('groups many tables by topic and keeps the engine', () => {
    const nodes = SHOP.map((n) => table(n));
    assignTableGroups(nodes, []);
    const g = Object.fromEntries(nodes.map((n) => [n.label, n.group]));
    expect(g).toMatchObject({ users: 'Users', user_settings: 'Users', sessions: 'Auth', refresh_tokens: 'Auth', pendingPayments: 'Payments', invoices: 'Payments', booking_guests: 'Bookings', chats: 'Messages', cities: 'Places' });
    expect(nodes.every((n) => n.sub === 'SQL')).toBe(true);
  });

  it('ignores schemas and a prefix that all tables share', () => {
    const plain = Object.values(groupsOf(SHOP));
    expect(Object.values(groupsOf(SHOP.map((n) => `public.${n}`)))).toEqual(plain);
    expect(Object.values(groupsOf(SHOP.map((n) => `acme_${n}`)))).toEqual(plain);
  });

  it("makes a box for the app's own words", () => {
    const g = groupsOf([...SHOP, 'vibes', 'vibe_tags', 'vibe_payments']);
    expect([g.vibes, g.vibe_tags, g.vibe_payments]).toEqual(['Vibe', 'Vibe', 'Vibe']);
  });

  it('places a name that says nothing by who uses it, and only if that is clear', () => {
    const edges = [...uses('be:1', 'zork', 'payments', 'invoices'), ...uses('be:2', 'blip', 'payments', 'users')];
    const g = groupsOf([...SHOP, 'zork', 'blip', 'blop'], edges);
    expect([g.zork, g.blip, g.blop]).toEqual(['Payments', 'Other', 'Other']);
  });

  it('has no topic with a single table', () => {
    const g = groupsOf([...SHOP, 'reviews']);
    expect(g.reviews).toBe('Community');
  });

  it('stays readable with hundreds of tables, and splits big topics', () => {
    const own = ['mint', 'plum', 'fern', 'moss', 'reed', 'sage', 'dill', 'lime', 'pear', 'kelp'];
    const names = [...SHOP, ...own.flatMap((w) => Array.from({ length: 20 }, (_, i) => `${w}_${'abcd'[i % 4]}x_${i}`)), ...Array.from({ length: 30 }, (_, i) => `invoice_${'abc'[i % 3]}x_${i}`)];
    const groups = Object.values(groupsOf(names));
    const tops = new Set(groups.map((g) => g.split(' · ')[0]));
    expect(tops.size).toBeLessThanOrEqual(13);
    expect(groups.some((g) => g.startsWith('Payments · '))).toBe(true);
    for (const g of new Set(groups)) if (g.includes(' · ')) expect(groups.filter((x) => x === g).length).toBeGreaterThanOrEqual(3);
  });

  it('gives the same boxes in any order, when run again, and with AI links', () => {
    const names = [...SHOP, 'zork', 'blip', 'reviews'];
    const edges = [...uses('be:1', 'zork', 'payments', 'invoices'), ...uses('be:2', 'blip', 'chats', 'messages')];
    const once = groupsOf(names, edges);
    expect(groupsOf([...names].reverse(), [...edges].reverse())).toEqual(once);

    const route: FlowNode = { id: 'be:3', lane: 'be', kind: 'endpoint', label: '/x', sub: '', group: 'API', file: 'a/x.ts', line: 1 };
    const nodes = [...names.map((n) => table(n)), route];
    assignTableGroups(nodes, edges);
    const graph: FlowGraph = { roots: [], nodes, edges, owners: {}, ownerIds: [], fileCount: 1 };
    const linked = applyAiLinks(graph, [{ from: 'be:3', to: 'db:zork', why: '' }, { from: 'be:3', to: 'db:users', why: '' }]);
    assignTableGroups(linked.nodes, linked.edges);
    expect(Object.fromEntries(linked.nodes.filter((n) => n.lane === 'db').map((n) => [n.label, n.group]))).toEqual(once);
    expect(route.group).toBe('API');
  });
});
