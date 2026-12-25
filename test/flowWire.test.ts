import { describe, expect, it } from 'vitest';
import { clean, type Lang } from '../src/flow/text';
import { extractWire } from '../src/flow/wire';

const facts = (src: string, lang: Lang) => extractWire(clean(src, lang), lang);
/** "kind:label", or "kind" without a label. */
const wire = (src: string, lang: Lang = 'js') => facts(src, lang).map((f) => (f.label === undefined ? f.kind : `${f.kind}:${f.label}`));

describe('React', () => {
  it('reads a login page', () => {
    const src = `
      export default function Login() {
        const [mode, setMode] = useState<Button>('x');
        return (
          <form onSubmit={(e) => { if (a > b) go(e); }}>
            <h1>Welcome <span>back</span></h1>
            <label htmlFor="mail">Email</label>
            <input id="mail" placeholder="you@garden.test" onChange={(e) => set(e.target.value)} />
            <Input type="password" placeholder="Password" />
            <Checkbox id="r" /><Label htmlFor="r">Remember me</Label>
            <input type="hidden" name="csrf" />
            <Button disabled={busy}>{busy && <Spinner />}{busy ? 'Logging in...' : 'Log in'}</Button>
            <button onClick={close}><XIcon /></button>
          </form>
        );
      }`;
    expect(wire(src)).toEqual(['title:Welcome back', 'input:Email', 'input:Password', 'toggle:Remember me', 'button:Log in']);
    const all = facts(src, 'js');
    expect(src.slice(all[0].pos)).toMatch(/^<h1>/);
    expect(all.map((f) => f.pos)).toEqual(all.map((f) => f.pos).sort((a, b) => a - b));
  });

  it('never uses keys, variables, paths or interpolated text as a label', () => {
    expect(wire(`<div>
      <h1>{t('auth.login.title')}</h1>
      <Input placeholder="form.email_label" />
      <input placeholder={hint} />
      <Button>{label}</Button>
      <Button>Pay {amount} now</Button>
      <Button title={\`Pay \${amount}\`} />
      <p>Hello {name}</p>
    </div>`)).toEqual(['title', 'input', 'input', 'button', 'button', 'button']);
  });

  it('shows data as one list, without the pieces of a row', () => {
    expect(wire(`<main>
      <PageHeader title="Plants" actions={<Button>Add plant</Button>} />
      <select>{kinds.map((k) => <option key={k}>Kind</option>)}</select>
      {plants.map((p) => (<div key={p.id}><p>Water me</p><button>Delete</button></div>))}
      <DataTable rows={rows} />
      <BarChart data={growth} /><PieChart className="h-4" />
      <Tabs><TabsList><TabsTrigger>One</TabsTrigger></TabsList></Tabs>
      <GoogleMap zoom={3} />
    </main>`)).toEqual(['title:Plants', 'button:Add plant', 'input', 'list', 'chart', 'tabs', 'map']);
    expect(wire('const names = plants.map((p) => p.name);')).toEqual([]);
  });

  it('leaves out dialogs, unless the file is a dialog', () => {
    const dialog = '<Dialog open={open}><DialogTitle>Sure?</DialogTitle><Button>Delete</Button></Dialog>';
    expect(wire(`<div><h1>Plants</h1>${dialog}</div>`)).toEqual(['title:Plants']);
    expect(wire(dialog)).toEqual(['button:Delete']);
  });

  it('takes the label of a field wrapper, and ignores markup in strings and comments', () => {
    expect(wire(`const mail = '<button>Open</button>'; const m2 = \`<h1>Hi</h1>\`; // <h1>Old</h1>
      <Field label="Plant name"><Input placeholder="Fern" /></Field>`)).toEqual(['input:Plant name']);
  });

  it('shortens long labels', () => {
    const [f] = facts(`<h1>${'Very long words '.repeat(10)}</h1>`, 'js');
    expect(f.label!.length).toBeLessThanOrEqual(40);
    expect(f.label).toMatch(/…$/);
  });
});

it('React Native', () => {
  expect(wire(`import { View } from 'react-native';
    const renderItem = ({ item }) => (<TouchableOpacity><Text>Open</Text></TouchableOpacity>);
    return (<View>
      <Text style={styles.big}>My garden</Text>
      <TextInput placeholder={'Search plants'} />
      <TouchableOpacity onPress={save}><Text>Save</Text></TouchableOpacity>
      <TouchableOpacity onPress={back}><Icon name="arrow" /></TouchableOpacity>
      <TouchableOpacity onPress={flip}><Icon name={on ? 'check-square' : 'square'} /><Text>Remind me</Text></TouchableOpacity>
      <Text style={styles.errorText}>Wrong</Text>
      <FlatList data={plants} renderItem={renderItem} />
      <MapView style={{ flex: 1 }} />
    </View>);`)).toEqual(['title:My garden', 'input:Search plants', 'button:Save', 'toggle:Remind me', 'list', 'map']);
});

it('Vue and Svelte', () => {
  expect(wire(`<template><!-- <h1>Old</h1> -->
    <h1>Plants</h1>
    <v-text-field label="Name" /><el-input :placeholder="'Height'" /><v-text-field :label="$t('a.b')" />
    <li v-for="p in plants" :key="p.id"><button>Cut</button></li>
    <v-btn @click="save">Save</v-btn><button>{{ label }}</button></template>`,
  )).toEqual(['title:Plants', 'input:Name', 'input:Height', 'input', 'list', 'button:Save', 'button']);
  expect(wire(`<h1>Plants</h1>{#each plants as p}<p>Row</p>{/each}<button on:click={save}>{#if busy}Wait...{:else}Save{/if}</button>`))
    .toEqual(['title:Plants', 'list', 'button:Save']);
});

describe('Flutter', () => {
  const screen = (body: string) => `class PlantPage extends StatelessWidget {
    const PlantPage({super.key});
    @override Widget build(BuildContext context) { return ${body}; } }`;

  it('reads a form', () => {
    expect(wire(screen(`Scaffold(
      appBar: AppBar(title: const Text('New plant'), actions: [IconButton(icon: Icon(Icons.add), onPressed: () {})]),
      body: ListView(children: [
        Text('Tell us about it', style: TextStyle(fontSize: 14)),
        TextFormField(validator: (v) => v!.isEmpty ? 'Required' : null, decoration: InputDecoration(labelText: 'Name', hintText: 'Fern')),
        CustomInputField(label: 'Height', hint: 'In cm'),
        _buildTextField('Colour', controller),
        Row(children: [Checkbox(value: a, onChanged: f), Text('Needs sun')]),
        SvgPicture.asset('assets/icons/leaf.svg'), Image.asset('assets/fern.png'),
        ElevatedButton(style: ElevatedButton.styleFrom(elevation: 0), onPressed: () { showDialog(builder: (_) => AlertDialog(title: Text('Saved'))); }, child: Text(busy ? 'Saving...' : 'Save')),
        AppPrimaryButton(title: 'Cancel', onTap: f),
        AppPrimaryButton(title: 'nav.cancel'.tr, onTap: f),
        GestureDetector(onTap: f, child: Center(child: Text('Skip'))),
        Text('Hi $name'), Text(user.name),
      ]))`), 'dart')).toEqual([
      'title:New plant', 'text:Tell us about it', 'input:Name', 'input:Height', 'input:Colour', 'toggle:Needs sun', 'image',
      'button:Save', 'button:Cancel', 'button', 'button:Skip',
    ]);
  });

  it('reads lists, maps and tabs, and uses the first text as title', () => {
    expect(wire(screen(`Column(children: [Text('Plants'), TabBar(tabs: [Tab(text: 'All')]),
      GoogleMap(initialCameraPosition: p), LineChart(LineChartData()),
      ListView.builder(itemBuilder: (_, i) => ListTile(title: Text('Row'))),
      ...plants.map((p) => PlantCard(title: 'Row')).toList(), SwitchListTile(title: Text('Alerts'), value: v)])`), 'dart'))
      .toEqual(['title:Plants', 'tabs', 'map', 'chart', 'list', 'toggle:Alerts']);
  });

  it('finds nothing in code without widgets', () => {
    expect(wire("class Repo { Future<List<User>> all() => api.get('/users').map((e) => User.fromJson(e)); }", 'dart')).toEqual([]);
  });
});

it('SwiftUI', () => {
  expect(wire(`struct PlantView: View { var body: some View {
    VStack {
      Text("Keep them green").font(.body)
      TextField("Name", text: $name)
      SecureField("Code", text: $code)
      Toggle("Needs sun", isOn: $sun)
      Image(systemName: "leaf")
      Button("Save") { save() }
      Button(action: { go() }) { Text("Skip") }
      List(plants) { p in Text("Row") }
    }
    .navigationTitle("New plant")
    .sheet(isPresented: $open) { Text("Hidden") }
  } }`, 'swift')).toEqual([
    'title:New plant', 'text:Keep them green', 'input:Name', 'input:Code', 'toggle:Needs sun', 'button:Save', 'button:Skip', 'list',
  ]);
});

it('Jetpack Compose', () => {
  expect(wire(`@Composable fun PlantScreen(vm: PlantModel) {
    Scaffold(topBar = { TopAppBar(title = { Text("New plant") }) }) {
      Text(text = "Tell us about it", style = MaterialTheme.typography.bodyMedium)
      OutlinedTextField(value = n, onValueChange = { n = it }, label = { Text("Name") })
      Switch(checked = s, onCheckedChange = { s = it })
      Button(onClick = { vm.save() }) { Text("Save") }
      Button(onClick = { vm.save() }) { Text(stringResource(R.string.skip)) }
      LazyColumn { items(plants) { p -> Text("Row") } }
    } }`, 'jvm')).toEqual(['title:New plant', 'text:Tell us about it', 'input:Name', 'toggle', 'button:Save', 'button', 'list']);
});

it('ignores languages and files without UI', () => {
  for (const lang of ['go', 'py', 'sql', 'prisma', 'php', 'jvm'] as Lang[]) expect(wire('x = "<h1>Hi</h1>"; Button("Save")', lang)).toEqual([]);
});

it('stays small and fast on big and broken files', () => {
  const row = '<div className="a"><h2>Plants</h2><p>Some text</p><Button onClick={() => go(1)}>Save</Button></div>\n';
  expect(facts(row.repeat(6000), 'js')).toHaveLength(40);
  const broken = ['<Button onClick={'.repeat(5000), '<ul '.repeat(5000), '<ul>'.repeat(5000), "Widget Text('a', ".repeat(5000)];
  for (const src of broken) {
    for (const lang of ['js', 'dart'] as Lang[]) {
      const c = clean(src, lang);
      const start = performance.now();
      extractWire(c, lang);
      expect(performance.now() - start, `${lang} ${src.slice(0, 20)}`).toBeLessThan(2000);
    }
  }
});
