import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hiddenKeys, pathOfKey } from '../src/flow/hiding';
import { rootsOf } from '../src/flow/roots';
import { FlowScanner } from '../src/flow/scan';
import type { FlowNode } from '../src/shared/flow';
import { cardMenu } from '../webview/flow/cardMenu';

const dir = (...p: string[]) => path.join(path.sep, 'x', ...p);
const APP = dir('shop', 'app');
const beside = rootsOf([APP, dir('shop', 'api')]);
const around = rootsOf([APP, dir('shop')]);

describe('stored paths and file keys', () => {
  it('uses the key of the workspace folder', () => {
    expect(hiddenKeys(beside, APP, ['ios', 'src/Login.tsx'])).toEqual(['app/ios', 'app/src/Login.tsx']);
  });

  it('finds the workspace folder inside of a linked folder', () => {
    expect(around.map((r) => r.key)).toEqual(['shop']);
    expect(hiddenKeys(around, APP, ['ios'])).toEqual(['shop/app/ios']);
    expect(pathOfKey(around, APP, 'shop/app/src/Login.tsx')).toBe('src/Login.tsx');
  });

  it('hides nothing when the workspace folder is not on the map', () => {
    expect(hiddenKeys(rootsOf([dir('other')]), APP, ['ios'])).toEqual([]);
    expect(pathOfKey([], APP, 'app/ios')).toBeUndefined();
  });

  it('leads back to the same path', () => {
    for (const roots of [beside, around]) {
      for (const p of ['ios', 'src/screens/Login', 'app/(auth)/[id].tsx', 'a..b/c']) {
        expect(pathOfKey(roots, APP, hiddenKeys(roots, APP, [p])[0])).toBe(p);
      }
    }
  });

  it('has no path for files outside of the workspace folder, or for the folder itself', () => {
    for (const key of ['api/routes/users.js', 'app', 'app/', 'apple/x.ts', 'nowhere/x.ts']) expect(pathOfKey(beside, APP, key), key).toBeUndefined();
    for (const key of ['shop/api/x.js', 'shop/app', 'shop/app/', 'shop/apple/x.ts', 'shop', 'app/x.ts']) expect(pathOfKey(around, APP, key), key).toBeUndefined();
  });

  it('does not trust the key', () => {
    for (const key of ['app/..', 'app/../api/x.js', 'app/src/../../x', 'app/./x', 'app//etc/passwd', 'app/src//x', 'app/src/', 'app/C:/x', 'app/..\\x', 'app/a\0b', '', '/', '../app/x']) {
      expect(pathOfKey(beside, APP, key), key).toBeUndefined();
    }
    for (const key of [undefined, null, 5, {}, ['app/x']]) expect(pathOfKey(beside, APP, key as never)).toBeUndefined();
  });
});

const node = (kind: FlowNode['kind'], file: string, id = `x:${file}`): FlowNode => ({
  id, kind, file, lane: kind === 'table' ? 'db' : kind === 'screen' ? 'fe' : 'be', label: '', sub: '', group: '', line: 1,
});
const screen = (file: string) => node('screen', file, `fe:${file}`);
const nothing = { agentMapCard: true, preventDefaultContextMenuItems: true };

describe('the menu of a card', () => {
  it('offers the file and its folder', () => {
    expect(cardMenu(screen('app/src/screens/Login/index.tsx'))).toEqual({
      agentMapKey: 'app/src/screens/Login/index.tsx', agentMapFolderKey: 'app/src/screens/Login', agentMapCard: true, preventDefaultContextMenuItems: true,
    });
    expect(cardMenu(node('endpoint', 'api/billing/pay.js')).agentMapFolderKey).toBe('api/billing');
    expect(cardMenu(node('job', 'api/billing/nightly.js')).agentMapKey).toBe('api/billing/nightly.js');
  });

  it('leaves out a folder that is most of the app', () => {
    for (const at of ['', 'src/', 'app/', 'lib/', 'pages/', 'screens/', 'src/screens/', 'src/components/', 'server/routes/', 'apps/web/src/Pages/', 'app/(tabs)/']) {
      expect(cardMenu(screen(`app/${at}Login.tsx`)), at).toEqual({ agentMapKey: `app/${at}Login.tsx`, agentMapCard: true, preventDefaultContextMenuItems: true });
    }
    expect(cardMenu(screen('app/app/(auth)/login.tsx')).agentMapFolderKey).toBe('app/app/(auth)');
  });

  it('offers nothing where hiding would not do what it says', () => {
    for (const kind of ['api', 'missing', 'external'] as const) expect(cardMenu(node(kind, ''))).toEqual(nothing);
    expect(cardMenu(node('missing', 'app/billing/x.ts'))).toEqual(nothing);
    expect(cardMenu(node('endpoint', ''))).toEqual(nothing);
    expect(cardMenu(node('table', 'api/db/schema.sql'))).toEqual(nothing);
    expect(cardMenu(node('file', 'app/src/theme/colors.ts'))).toEqual(nothing);
    expect(cardMenu(undefined)).toEqual(nothing);
    expect(cardMenu(undefined, [])).toEqual(nothing);
  });

  it('offers the common folder of a folded card, and no file', () => {
    const folder = (...files: string[]) => cardMenu(undefined, files.map(screen));
    expect(folder('app/src/admin/users/List.tsx', 'app/src/admin/Home.tsx')).toEqual({ agentMapFolderKey: 'app/src/admin', agentMapCard: true, preventDefaultContextMenuItems: true });
    expect(folder('app/src/admin/Home.tsx')).toEqual({ agentMapFolderKey: 'app/src/admin', agentMapCard: true, preventDefaultContextMenuItems: true });
    expect(folder('app/src/admin/A.tsx', 'app/src/administration/B.tsx')).toEqual(nothing); // "src", not "admin"
    expect(folder('app/admin/A.tsx', 'app/shop/B.tsx')).toEqual(nothing);
    expect(folder('app/admin/A.tsx', 'web/admin/A.tsx')).toEqual(nothing);
    expect(cardMenu(undefined, [node('table', 'api/db/a.sql'), node('table', 'api/db/b.sql')])).toEqual(nothing);
    // Calls without code have no say in it.
    expect(cardMenu(undefined, [node('endpoint', 'api/billing/pay.js'), node('missing', '')]).agentMapFolderKey).toBe('api/billing');
  });
});

it('takes the card off the map, also in a workspace inside of a linked folder', async () => {
  const shop = await mkdtemp(path.join(tmpdir(), 'hiding-'));
  try {
    const app = path.join(shop, 'mobile');
    const files: Record<string, string> = {
      'package.json': '{"dependencies":{"expo-router":"3","react-native":"1"}}',
      // A page that only hands on the screen: hiding the screen's file would leave an empty card.
      'app/login.tsx': `export { default } from '../src/login/Login';`,
      'app/home.tsx': 'export default function Home() { return <Text>Hi</Text>; }',
      'src/login/Login.tsx': 'export default function Login() { return <Text>Log in</Text>; }',
    };
    for (const [name, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(app, name)), { recursive: true });
      await writeFile(path.join(app, name), text);
    }
    const roots = rootsOf([app, shop]);
    const screens = async (hidden: string[]) => (await new FlowScanner().scan(roots, hiddenKeys(roots, app, hidden))).nodes.filter((n) => n.kind === 'screen');
    const before = await screens([]);
    expect(before.map((n) => n.label).sort()).toEqual(['Home', 'Login']);

    const login = before.find((n) => n.label === 'Login')!;
    expect(login.file).toMatch(/src\/login\/Login\.tsx$/);
    expect((await screens(['src/login/Login.tsx'])).map((n) => n.label).sort()).toEqual(['Home', 'Login']);
    const stored = pathOfKey(roots, app, cardMenu(login).agentMapKey!)!;
    expect(stored).toBe('app/login.tsx');
    expect((await screens([stored])).map((n) => n.label)).toEqual(['Home']);
  } finally {
    await rm(shop, { recursive: true });
  }
});
