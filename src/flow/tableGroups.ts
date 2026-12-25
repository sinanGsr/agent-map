// Boxes for database tables. "SQL, 618 tables" says nothing, so many tables are grouped by topic: "Payments", "Auth".
// Three clues, from strong to weak: a first word many tables share, well-known words, and which tables are used together.
import type { FlowEdge, FlowNode } from '../shared/flow';

/** Up to this many tables, one box per engine is readable. */
const FEW_TABLES = 12;
/** With "Other" that makes 13 boxes: the overview has room for 14. */
const MAX_TOPICS = 12;
/** A topic with more tables than this gets sub-boxes: "Payments · Invoice". */
const MAX_GROUP = 14;
const MIN_PART = 3;
const OTHER = 'Other';

/**
 * Words that mean the same topic in most apps, in singular. `near` is where a topic goes when it is too small
 * for a box of its own; it never leads back in a circle.
 */
const TOPICS: { name: string; near?: string; words: string }[] = [
  { name: 'Users', words: 'user account profile customer member membership follow follower following owner address contact guest friend person people employee staff organization team' },
  { name: 'Auth', near: 'Users', words: 'auth session token otp credential password login permission role verification verify verified identity device passkey oauth 2fa mfa' },
  { name: 'Payments', words: 'payment invoice refund billing subscription plan transaction ledger payout withdrawal wallet price currency fx credit settlement treasury journal cash receipt receivable financial finance expense tax entitlement bank card quote contract' },
  { name: 'Bookings', near: 'Orders', words: 'booking reservation appointment trip travel availability waiver ticketing' },
  { name: 'Orders', near: 'Payments', words: 'order cart checkout delivery shipment shipping sale' },
  { name: 'Catalog', near: 'Bookings', words: 'product catalog variant inventory stock category listing service brand storefront store menu' },
  { name: 'Marketing', near: 'Catalog', words: 'campaign promotion promo coupon deal offer banner discount referral featured highlight lead' },
  { name: 'Community', near: 'Users', words: 'community post discussion comment reaction like social story forum feed group tournament vote blog' },
  { name: 'Messages', near: 'Community', words: 'message chat conversation thread inbox inquiry' },
  { name: 'Notifications', near: 'Messages', words: 'notification push alert email sms reminder' },
  { name: 'Reviews', near: 'Community', words: 'review rating testimonial' },
  { name: 'Moderation', near: 'Support', words: 'moderation appeal strike restriction ban block risk trust claim abuse' },
  { name: 'Support', near: 'Messages', words: 'support ticket dispute complaint incident faq feedback help' },
  { name: 'Places', words: 'location place city country region geo map lake road territory navigation route floor mall venue building' },
  { name: 'Media', near: 'Community', words: 'media image photo video file attachment asset upload gallery' },
  { name: 'Knowledge', near: 'AI', words: 'knowledge kb document article wiki fact taxonomy' },
  { name: 'AI', near: 'System', words: 'ai embedding prompt semantic vector memory assistant agent llm tool retrieval voice generation' },
  { name: 'Analytics', near: 'System', words: 'metric analytics telemetry statistic stat usage report activity tracking' },
  { name: 'System', words: 'job outbox config configuration setting audit log migration schema sync feature flag cache queue webhook idempotency snapshot import export maintenance seed backup offline preference control' },
];
const TOPIC_OF = new Map(TOPICS.flatMap((t) => t.words.split(' ').map((w) => [w, t.name] as const)));
/** First words that say who a table belongs to, not what it is about. */
const VAGUE = new Set('platform app core base main public private internal external legacy pending daily'.split(' '));
const NEAR = new Map(TOPICS.map((t) => [t.name, t.near]));

interface Table {
  node: FlowNode;
  /** Words of the name, lower case and singular, without what every table shares. */
  words: string[];
  /** '' while nothing fits. */
  topic: string;
  /** The topic it was in before that one was joined with its neighbour. */
  part: string;
}

/** Sets the group of every table. Reads only names, engines and links, so running it again gives the same boxes. */
export function assignTableGroups(nodes: FlowNode[], edges: FlowEdge[]): void {
  const tables = nodes.filter((n) => n.kind === 'table').map((node): Table => ({ node, words: wordsOf(node.label), topic: '', part: '' }));
  if (tables.length <= FEW_TABLES) {
    for (const t of tables) t.node.group = t.node.sub;
    return;
  }
  // The order files are read in must not decide anything.
  tables.sort((a, b) => (a.node.id < b.node.id ? -1 : 1));
  dropSharedPrefix(tables);

  const families = familyNames(tables);
  for (const list of byFirstWord(tables).values()) placeTogether(list, families, () => true);
  limitTopics(tables, families);
  adoptByUse(tables, edges);
  nameGroups(tables);
}

// ---------- names ----------

/** "public.UserBookings" -> ["user", "booking"] */
export function wordsOf(name: string): string[] {
  const table = name.split('.').pop() || name; // the schema says where a table is, not what it is about
  return table
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\d]+/u)
    .filter(Boolean)
    .map(singular);
}

function singular(w: string): string {
  if (w.length < 4 || /(ss|us|is)$/.test(w)) return w;
  if (w.endsWith('ies')) return w.length > 4 ? w.slice(0, -3) + 'y' : w.slice(0, -1);
  if (/(ss|sh|ch|x)es$/.test(w)) return w.slice(0, -2);
  return w.replace(/s$/, '');
}

/** "wp_posts", "wp_users": a word nearly every table starts with is the app's name, not a topic. */
function dropSharedPrefix(tables: Table[]): void {
  for (;;) {
    const [word, count] = [...countBy(tables, (t) => t.words[0])].sort(bySize)[0];
    if (!word || count < tables.length * 0.7) return;
    const longer = tables.filter((t) => t.words[0] === word && t.words.length > 1);
    if (!longer.length) return;
    for (const t of longer) t.words = t.words.slice(1);
  }
}

/** First words that are shared by many tables and mean something in this app only: "mall", "vibe". */
function familyNames(tables: Table[]): Map<string, string> {
  const min = Math.max(MIN_PART, Math.round(tables.length / 50));
  const names = new Map<string, string>();
  for (const [word, count] of countBy(tables, (t) => t.words[0])) {
    if (!ownWord(word) || count < min) continue;
    // Never the name of a known topic: the two would share a box by accident.
    const name = capital(word);
    if (!NEAR.has(name)) names.set(word, name);
  }
  return names;
}

/** The first word that says something decides: "pending_payments" is about payments, "payment_reviews" too. */
function topicByName(t: Table, families: Map<string, string>, allowed: (topic: string) => boolean): string {
  const family = families.get(t.words[0]);
  if (family && allowed(family)) return family;
  for (const w of t.words) {
    const topic = TOPIC_OF.get(w);
    if (topic && allowed(topic)) return topic;
  }
  return '';
}

/** A word only this app gives a meaning, so its tables belong together. */
const ownWord = (word: string | undefined) => !!word && word.length > 1 && !TOPIC_OF.has(word) && !VAGUE.has(word);

/**
 * Topics for tables with the same first word. If that is the app's own word, they stay together when most of them point
 * to one topic: "proximity_consents" follows the "proximity_campaigns". Otherwise each goes by its own name.
 */
function placeTogether(list: Table[], families: Map<string, string>, allowed: (topic: string) => boolean): void {
  const topics = list.map((t) => topicByName(t, families, allowed));
  const sizes = countBy(topics.filter(Boolean), (topic) => topic);
  const [first] = [...sizes].sort(bySize);
  const known = topics.filter(Boolean).length;
  const shared = ownWord(list[0].words[0]) && first && first[1] >= 2 && first[1] > known / 2 ? first[0] : undefined;
  list.forEach((t, i) => (t.topic = shared ?? topics[i]));
}

function byFirstWord(tables: Table[]): Map<string, Table[]> {
  const out = new Map<string, Table[]>();
  for (const t of tables) push(out, t.words[0] ?? '', t);
  return out;
}

// ---------- number of boxes ----------

/** Joins the smallest topic with its neighbour until there are few enough, and none has a single table. */
function limitTopics(tables: Table[], families: Map<string, string>): void {
  const closed = new Set<string>();
  for (;;) {
    const sizes = countBy(tables, (t) => t.topic);
    sizes.delete('');
    const smallest = [...sizes].sort(bySize).at(-1);
    if (!smallest || (smallest[1] > 1 && sizes.size <= MAX_TOPICS)) return;
    const [topic] = smallest;
    closed.add(topic);

    let near = NEAR.get(topic);
    while (near && !sizes.has(near)) near = NEAR.get(near);
    const members = tables.filter((t) => t.topic === topic);
    if (near) {
      for (const t of members) {
        t.part ||= topic;
        t.topic = near;
      }
    } else {
      // No neighbour: maybe later words of the names fit a topic that is still there.
      for (const list of byFirstWord(members).values()) placeTogether(list, families, (name) => sizes.has(name) && !closed.has(name));
    }
  }
}

/** A table whose name says nothing goes where the tables are that the same routes and screens use, if that is clear. */
function adoptByUse(tables: Table[], edges: FlowEdge[]): void {
  const byId = new Map(tables.map((t) => [t.node.id, t]));
  const usedBy = new Map<string, Table[]>();
  for (const e of edges) {
    const t = e.kind === 'data' && e.source === 'code' ? byId.get(e.to) : undefined;
    if (!t) continue;
    push(usedBy, e.from, t);
  }

  // Tables that share the app's own word are asked about as one.
  const votes = new Map<string, Map<string, number>>();
  const keyOf = (t: Table) => (ownWord(t.words[0]) ? t.words[0] : t.node.id);
  for (const used of usedBy.values()) {
    const open = used.filter((t) => !t.topic);
    if (!open.length) continue;
    const topics = countBy(used.filter((t) => t.topic), (t) => t.topic);
    for (const t of open) {
      let mine = votes.get(keyOf(t));
      if (!mine) votes.set(keyOf(t), (mine = new Map()));
      // A route with 3 tables says a lot about them, a screen that reaches 300 says nothing.
      for (const [topic, n] of topics) mine.set(topic, (mine.get(topic) ?? 0) + n / used.length ** 2);
    }
  }
  const loose = tables.filter((t) => !t.topic);
  for (const t of loose) {
    const mine = votes.get(keyOf(t));
    if (!mine) continue;
    const [first] = [...mine].sort(bySize);
    const total = [...mine.values()].reduce((a, b) => a + b, 0);
    // A box "Other" with one table is worse than a likely guess.
    if (first && (first[1] > total / 2 || loose.length === 1)) t.topic = first[0];
  }
}

// ---------- labels ----------

function nameGroups(tables: Table[]): void {
  const byTopic = new Map<string, Table[]>();
  for (const t of tables) push(byTopic, t.topic, t);
  for (const [topic, list] of byTopic) {
    const part = topic && list.length > MAX_GROUP ? partOf(topic) : () => '';
    const sizes = countBy(list, part);
    for (const t of list) {
      const p = part(t);
      t.node.group = (topic || OTHER) + (p && sizes.get(p)! >= MIN_PART ? ` · ${p}` : '');
    }
  }
}

/** What a table is about inside its topic: the topic it came from, or the first word that is not the topic itself. */
const partOf = (topic: string) => (t: Table): string => {
  if (t.part) return t.part;
  const word = t.words.find((w) => capital(w) !== topic && !topic.startsWith(capital(w)));
  return word ? capital(word) : '';
};

const capital = (w: string) => (w.length < 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1));

function countBy<T>(items: T[], key: (item: T) => string | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const it of items) out.set(key(it) ?? '', (out.get(key(it) ?? '') ?? 0) + 1);
  return out;
}

function push<T>(map: Map<string, T[]>, key: string, item: T): void {
  const list = map.get(key);
  if (list) list.push(item);
  else map.set(key, [item]);
}

/** Largest first; equal sizes by name, so the order never depends on which file was read first. */
const bySize = (a: [string, number], b: [string, number]) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1);
