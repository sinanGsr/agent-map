import { describe, expect, it } from 'vitest';
import { extractColumns } from '../src/flow/columns';
import { extract } from '../src/flow/extract';
import { clean, type Lang } from '../src/flow/text';

/** { table: "name type, name type" }: easy to read in a failing test. */
const cols = (src: string, lang: Lang) =>
  Object.fromEntries(
    extractColumns(clean(src, lang), lang).map((f) => [f.table, f.columns.map((c) => (c.type ? `${c.name} ${c.type}` : c.name)).join(', ')]),
  );

describe('SQL', () => {
  it('reads CREATE TABLE without constraints, defaults and values', () => {
    const src = `
      CREATE TABLE IF NOT EXISTS "public"."planets" (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), -- a comment, with a comma
        "Full Name" character varying(80) NOT NULL DEFAULT 'a, b)',
        mass numeric(10, 2) CHECK (mass > 0),
        key text,
        index int,
        kind enum('rocky','gas') NOT NULL,
        spot geography(Point, 4326),
        tags text[] DEFAULT '{}',
        seen timestamp with time zone,
        born timestamp(3) without time zone,
        ratio double precision,
        state public.planet_state,
        untyped NOT NULL,
        PRIMARY KEY (id), CONSTRAINT c1 CHECK (mass < 9), FOREIGN KEY (id) REFERENCES x(id),
        UNIQUE (mass, key), CHECK (mass > 1), KEY idx_a (mass), INDEX (mass), EXCLUDE USING gist (id WITH =), LIKE other
      );
      CREATE TABLE copy AS SELECT 1;`;
    expect(cols(src, 'sql')).toEqual({
      planets:
        'id uuid, Full Name varchar(80), mass numeric(10,2), key text, index int, kind enum, spot geography(Point,4326), tags text[], ' +
        'seen timestamptz, born timestamp(3), ratio double precision, state planet_state, untyped',
    });
  });

  it('reads ALTER TABLE, also inside EXECUTE', () => {
    const src = `
      ALTER TABLE ONLY moons ADD COLUMN IF NOT EXISTS radius int DEFAULT 1, DROP COLUMN old, ADD phase text;
      ALTER TABLE moons ADD CONSTRAINT u UNIQUE (radius);
      ALTER TABLE moons ALTER COLUMN radius TYPE bigint;
      DO $$ BEGIN EXECUTE 'ALTER TABLE rings ADD COLUMN width real'; END $$;`;
    expect(cols(src, 'sql')).toEqual({ moons: 'radius int, phase text', rings: 'width real' });
  });

  it('reads SQL inside strings of other languages', () => {
    expect(cols('const ddl = `CREATE TABLE comets (\n id SERIAL PRIMARY KEY, -- x\n tail TEXT\n)`', 'go')).toEqual({ comets: 'id SERIAL, tail TEXT' });
    expect(cols(`db.run("CREATE TABLE a1 (" +\n "id INTEGER, " + "\\"n\\" TEXT)"); db.run("x")`, 'js')).toEqual({ a1: 'id INTEGER, n TEXT' });
    expect(cols('q(`CREATE TABLE ${name} (id int)`); q(`ALTER TABLE b1 ADD COLUMN ${col} int`)', 'js')).toEqual({});
  });

  it('caps the number of columns and merges repeats', () => {
    const many = Array.from({ length: 90 }, (_, i) => `c${i} int`).join(',');
    const facts = extractColumns(clean(`CREATE TABLE big (${many}); CREATE TABLE big (c0 text);`, 'sql'), 'sql');
    expect(facts).toHaveLength(1);
    expect(facts[0].columns).toHaveLength(60);
    expect(facts[0].columns[0]).toEqual({ name: 'c0', type: 'int' });
  });
});

describe('ORM models', () => {
  it('Prisma: maps names, leaves relations out', () => {
    const src = `
enum Mood { HAPPY SAD }
model Pilot {
  id     Int     @id @default(autoincrement())
  name   String? @map("full_name")
  mood   Mood
  tags   String[]
  ships  Ship[]
  other  Elsewhere
  @@index([name])
  @@map("pilots")
}
model Ship {
  id      Int   @id
  extra   Json  @default("{}")
  pilot   Pilot @relation(fields: [pilotId], references: [id])
  pilotId Int
}`;
    expect(cols(src, 'prisma')).toEqual({
      pilots: 'id Int, full_name String, mood Mood, tags String[]',
      Ship: 'id Int, extra Json, pilotId Int',
    });
    expect(extract(src, 'prisma').tables.map((t) => t.name)).toEqual(['pilots', 'Ship']);
  });

  it('Drizzle', () => {
    const src = `
export const crews = pgTable('crews', {
  id: uuid('id').primaryKey().defaultRandom(),
  leadId: integer('lead_id').references(() => pilots.id),
  size: numeric({ precision: 10, scale: 2 }),
  ...timestamps,
}, (t) => ({ idx: index('i').on(t.id) }));
export const logs = sqliteTable("logs", (t) => ({ id: t.integer().primaryKey(), note: t.text('body') }));`;
    expect(cols(src, 'js')).toEqual({ crews: 'id uuid, lead_id integer, size numeric', logs: 'id integer, body text' });
  });

  it('TypeORM', () => {
    const src = `
@Entity('stations')
export class Station extends Base {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'call_sign', type: 'varchar', length: 20, default: 'secret' })
  @Index()
  callSign!: string;
  @Column() private crewCount?: number;
  @ManyToOne(() => Orbit, (o) => o.stations) orbit: Orbit;
  @CreateDateColumn() createdAt: Date;
}`;
    expect(cols(src, 'js')).toEqual({ stations: 'id uuid, call_sign varchar, crewCount number, createdAt Date' });
  });

  it('Mongoose: only when the schema is in the file', () => {
    const src = `
const mongoose = require('mongoose');
const roverSchema = new mongoose.Schema({
  name: { type: String, required: true, default: 'secret' },
  wheels: Number,
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'Pilot' },
  tags: [String],
  spot: { lat: Number, lng: Number },
}, { timestamps: true });
module.exports = mongoose.model('Rover', roverSchema);
mongoose.model('Probe', new Schema({ name: String }));
mongoose.model('Lost', importedSchema);`;
    expect(cols(src, 'js')).toEqual({ Rover: 'name String, wheels Number, owner ObjectId, tags String[], spot', Probe: 'name String' });
  });

  it('Sequelize', () => {
    const src = `sequelize.define('fuel', { grade: DataTypes.STRING, price: { type: DataTypes.DECIMAL(10, 2), field: 'unit_price', defaultValue: 7 }, kind: DataTypes.ENUM('a', 'b') }, { tableName: 'x' });`;
    expect(cols(src, 'js')).toEqual({ fuel: 'grade STRING, unit_price DECIMAL(10,2), kind ENUM' });
  });

  it('SQLAlchemy', () => {
    const src = `
class Probe(Base):
    """Has: a = Column(Integer)
    b = Column(Integer)"""
    __tablename__ = "probes"
    LIMIT = 5
    id = Column(Integer, primary_key=True)
    label = db.Column("probe_label", db.String(50), default="secret")
    crew_id = Column(ForeignKey("crews.id"))
    speed: Mapped[Optional[float]] = mapped_column(
        nullable=True,
    )
    code: Mapped[str]
    crew = relationship("Crew")

    def go(self):
        x = Column(Integer)

other = Column(Integer)
`;
    expect(cols(src, 'py')).toEqual({ probes: 'id Integer, probe_label String(50), crew_id, speed float, code str' });
  });

  it('Django', () => {
    const src = `
class Mission(models.Model):
    title = models.CharField(max_length=80, default="secret")
    lead = models.ForeignKey(
        "Pilot", on_delete=models.CASCADE, db_column="lead_ref")
    crews = models.ManyToManyField(Crew)

    class Meta:
        ordering = ["title"]

class Form(forms.Form):
    title = forms.CharField()
`;
    expect(cols(src, 'py')).toEqual({ Mission: 'title CharField, lead_ref ForeignKey' });
  });
});

describe('Firebase', () => {
  it('Firestore in JS: chained, modular and in a transaction', () => {
    const src = `
import { doc } from 'firebase/firestore';
await db.collection('guests').doc(id).set({ name, 'first-seen': now(), nested: { inner: 1 }, ...rest, [dyn]: 1 }, { merge: true });
await db.collection('guests').doc(id).update({ 'address.city': c, 'a/b': 1, old: FieldValue.delete() });
await addDoc(collection(db, 'visits'), { at: 1, by: 'secret' });
await setDoc(doc(db, 'rooms', id), { size: 2 });
await updateDoc(doc(collection(db, 'rooms'), id), { floor: 3 });
t.set(db.collection('audit').doc(), { action: 'x' });
await db.collection('guests').doc(id).collection('notes').add({ text });`;
    expect(cols(src, 'js')).toEqual({
      guests: 'name, first-seen, nested, address', visits: 'at, by', rooms: 'size, floor', audit: 'action', notes: 'text',
    });
  });

  it('does not guess the collection', () => {
    const src = `
import 'firebase/firestore';
db.collection(COL.users).doc(id).set({ a: 1 });
setDoc(doc(db, 'guests', id, 'notes', n), { b: 1 });
ref.set({ c: 1 }); set({ d: 1 }); list.push({ e: 1 });
batch.set(ref, { f: db.collection('guests').doc(id) });
db.collection('guests').get().then((s) => s.docs.push({ g: 1 }));
const s = "db.collection('guests').add({ h: 1 })";`;
    expect(cols(src, 'js')).toEqual({});
  });

  it('Realtime Database', () => {
    const src = `
const db = admin.database();
db.ref('pets/' + id).set({ name: 'secret', age: 3 });
db.ref(\`pets/\${id}/vet\`).set({ phone: 1 });
db.ref('pets').push({ color: 'x' });
db.ref('chat').child(room).push().set({ text: 't' });
db.ref().update({ 'pets/1': 1 });
update(ref(db, \`pets/\${id}\`), { weight: 4 });`;
    expect(cols(src, 'js')).toEqual({ pets: 'name, age, color, weight', chat: 'text' });
  });

  it('Dart', () => {
    const src = `
import 'package:cloud_firestore/cloud_firestore.dart';
await _firestore
    .collection('sailors')
    .doc(user.uid)
    .set({
  'name': name, // comment
  if (bio != null) 'bio': bio,
  '\${kind}_at': 1,
  '$kind': 1,
  key: 2,
  ...extra,
}, SetOptions(merge: true));
await FirebaseFirestore.instance.collection('sailors').add(<String, dynamic>{"rank": 'secret'});`;
    expect(cols(src, 'dart')).toEqual({ sailors: 'name, bio, rank' });
  });
});

it('stays fast on large and broken files', () => {
  const samples: [string, Lang][] = [
    ['CREATE TABLE a (', 'sql'], ['ALTER TABLE a ADD b int ', 'sql'], [' \n', 'py'], ["db.collection('a').doc(b).set({ firebase", 'js'],
    ["x.push({a: [", 'js'], ["@Entity('a') class B {", 'js'], ['set(aaaa.', 'dart'], ['class A(models.Model):\n    x = models.CharField(\n', 'py'],
    ["class A(B):\n    __tablename__ = 'a'\n    x = Column(\n", 'py'], ['model A {\n', 'prisma'], ['"a" + ', 'js'],
  ];
  for (const [piece, lang] of samples) {
    const c = clean(piece.repeat(Math.ceil(600_000 / piece.length)), lang);
    const t = performance.now();
    extractColumns(c, lang);
    const ms = performance.now() - t;
    expect(ms, piece).toBeLessThan(1000);
  }
}, 60_000);
