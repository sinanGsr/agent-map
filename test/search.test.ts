import { expect, it } from 'vitest';
import type { FlowNode } from '../src/shared/flow';
import { search } from '../webview/flow/search';

const node = (label: string, more: Partial<FlowNode> = {}): FlowNode => ({ id: label, lane: 'fe', kind: 'screen', label, sub: '', group: '', file: `app/src/${label}.tsx`, line: 1, ...more });
const nodes = [
  node('Bookings', { wire: [{ kind: 'image' }, { kind: 'button', label: 'Cancel booking' }, { kind: 'text', label: 'Cancelled trips' }] }),
  node('users', { lane: 'db', kind: 'table', file: 'app/db/schema.sql', columns: [{ name: 'id' }, { name: 'email' }] }),
  node('Cancellation policy'),
];
const found = (q: string, most?: number) => search(nodes, q, most).map((f) => [f.node.label, f.by]);

it('finds names first, then what is on the card, each card once', () => {
  expect(found('cancel')).toEqual([['Cancellation policy', undefined], ['Bookings', 'button "Cancel booking"']]);
  expect(found('EMAIL')).toEqual([['users', 'column email']]);
  expect(found('schema.sql')).toEqual([['users', 'schema.sql']]);
  expect(found('cancel', 1)).toEqual([['Cancellation policy', undefined]]);
});

it('looks inside only from three letters on, and finds nothing for nothing', () => {
  expect(found('em')).toEqual([]);
  expect(found('  ')).toEqual([]);
});
