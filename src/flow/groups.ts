// Which box a node is drawn in. The aim is boxes a person would draw: "Auth", "Bookings", "Admin".
import type { FlowNode } from '../shared/flow';

const AUTH = /(^|[^a-z])(auth|authentication|log ?in|log ?out|sign ?(in|up|out)|register|registration|otp|forgot|reset password|new password|forget|2fa|verify (email|phone|code|otp)|refresh token)([^a-z]|$)/i;
/** A box with more members than this is split by the next path segment. */
const MAX_GROUP = 14;
const NOISE = /^(api|rest|v\d+|src|lib|app|apps|packages|pages?|screens?|views?|presentation|features?|modules?|ui|routes?|components|index|page|me|:id|\*|\[.*|\(.*|:.*)$/i;

export function humanize(name: string): string {
  const words = name
    .replace(/(Screen|Page|View|Activity|Fragment|ViewController|Component)$/, '')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[-_.]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

export const isAuth = (s: string) => AUTH.test(s.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[-_/.]+/g, ' '));

/** From general to specific: ["admin", "listings"]. */
function trail(n: FlowNode): string[] {
  if (n.lane === 'be') return n.label.split('/').filter((s) => s && !NOISE.test(s));
  if (n.sub.startsWith('/')) return n.sub.split('/').filter((s) => s && !NOISE.test(s));
  // No route: use the folders below screens/ or pages/.
  const dirs = n.file.split('/').slice(1, -1);
  const at = dirs.findIndex((d) => /^(screens?|pages?|views?|features?|modules?)$/i.test(d));
  return at < 0 ? [] : dirs.slice(at + 1).filter((d) => !NOISE.test(d));
}

export function assignGroups(nodes: FlowNode[]): void {
  // Calls without a backend get the same kind of boxes, under a name of their own.
  const missing = nodes.filter((n) => (n.kind === 'missing' || n.kind === 'api') && !n.group);
  for (const n of missing) if (isAuth(n.label)) n.group = 'Auth';
  split(missing.filter((n) => !n.group).map((node) => ({ node, trail: trail(node) })), 0, '');
  const size = new Map<string, number>();
  missing.forEach((n) => size.set(n.group, (size.get(n.group) ?? 0) + 1));
  for (const n of missing) n.group = n.group && size.get(n.group)! > 1 && missing.length > 8 ? n.group : missing.length > 8 ? 'Other' : n.kind === 'api' ? 'API' : 'Not found';

  for (const lane of ['be', 'fe'] as const) {
    const open: { node: FlowNode; trail: string[] }[] = [];
    for (const node of nodes) {
      if (node.lane !== lane || node.group || node.kind === 'missing' || node.kind === 'api') continue;
      if (isAuth(`${node.label} ${trail(node).join(' ')}`)) node.group = 'Auth';
      else open.push({ node, trail: trail(node) });
    }
    split(open, 0, '');

    // Boxes of one are clutter too.
    const size = new Map<string, number>();
    open.forEach(({ node }) => size.set(node.group, (size.get(node.group) ?? 0) + 1));
    for (const { node } of open) if (size.get(node.group) === 1) node.group = '';

    // Flat folders ("screens/BookingList", "screens/BookingDetail"): cluster by the first word.
    const flat = nodes.filter((n) => n.lane === lane && n.group === '');
    const word = (n: FlowNode) => (n.lane === 'be' ? trail(n)[0] ?? '' : n.label).split(/[ /-]/)[0].replace(/([^s])s$/, '$1');
    const count = new Map<string, number>();
    flat.forEach((n) => count.set(word(n), (count.get(word(n)) ?? 0) + 1));
    for (const n of flat) n.group = word(n) && count.get(word(n))! >= 3 && flat.length > 6 ? humanize(word(n)) : lane === 'fe' ? 'Screens' : 'API';
  }
}

function split(items: { node: FlowNode; trail: string[] }[], depth: number, parent: string): void {
  const buckets = new Map<string, typeof items>();
  for (const it of items) {
    const key = it.trail[depth]?.toLowerCase() ?? '';
    const list = buckets.get(key);
    if (list) list.push(it);
    else buckets.set(key, [it]);
  }
  for (const [key, list] of buckets) {
    // Boxes of one are clutter: keep them with their parent.
    const name = !key || (parent && list.length < 2) ? parent : parent ? `${parent} · ${humanize(key)}` : humanize(key);
    if (key && list.length > MAX_GROUP && depth < 2) split(list, depth + 1, name);
    else for (const { node } of list) node.group = name;
  }
}
