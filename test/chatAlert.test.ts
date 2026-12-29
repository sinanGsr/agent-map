import { beforeEach, describe, expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({ messages: [] as string[], passing: [] as string[], ran: [] as string[], pick: undefined as string | undefined, bar: { shown: false, text: '' } as any }));
vi.mock('vscode', () => ({
  StatusBarAlignment: { Left: 1 },
  ThemeColor: class {},
  Disposable: { from: () => ({ dispose() {} }) },
  commands: { executeCommand: (c: string) => ui.ran.push(c) },
  window: {
    createStatusBarItem: () => Object.assign(ui.bar, { show: () => (ui.bar.shown = true), hide: () => (ui.bar.shown = false) }),
    setStatusBarMessage: (t: string) => ui.passing.push(t),
    showInformationMessage: async (t: string) => (ui.messages.push(t), ui.pick),
  },
}));
import { registerChatAlert } from '../src/chat/chatAlert';

function setup(visible: boolean) {
  let onPost: (m: any) => void = () => {};
  let onVisible = () => {};
  const map = { is: visible, visible: () => map.is, onDidChangeVisible: (f: () => void) => ((onVisible = f), { dispose() {} }) };
  let now: any = { working: false };
  registerChatAlert({ progress: () => now, onDidPost: (f: any) => ((onPost = f), { dispose() {} }) } as any, map as any);
  return {
    chat: (p: object) => { now = p; onPost({ type: 'chatStatus' }); },
    look: (v: boolean) => { map.is = v; onVisible(); },
  };
}
const ask = { id: 'a1', kind: 'permission', tool: 'Edit', detail: 'src/a.ts', status: 'waiting' };

describe('chat alert', () => {
  beforeEach(() => void Object.assign(ui, { messages: [], passing: [], ran: [], pick: undefined }));

  it('says once that Claude waits while the map is hidden, and opens it', async () => {
    const t = setup(false);
    ui.pick = 'Show on Map';
    t.chat({ working: true });
    expect([ui.bar.shown, ui.bar.text]).toEqual([true, expect.stringContaining('working')]);
    expect(ui.messages).toEqual([]);
    t.chat({ working: true, waiting: ask });
    t.chat({ working: true, waiting: ask });
    await Promise.resolve();
    expect(ui.messages).toEqual(['Claude waits for your OK: Edit src/a.ts']);
    expect(ui.bar.text).toContain('needs your OK');
    expect(ui.ran).toEqual(['agentMap.open']);
    t.chat({ working: false });
    expect([ui.bar.shown, ui.passing.length]).toEqual([false, 1]);
  });

  it('stays out of the way while the map is visible', () => {
    const t = setup(true);
    t.chat({ working: true, waiting: ask });
    expect([ui.bar.shown, ui.messages]).toEqual([false, []]);
    t.look(false); // the user looks at the code to decide: the entry in the bar is enough
    expect([ui.bar.shown, ui.messages]).toEqual([true, []]);
    t.look(true);
    t.chat({ working: false });
    expect([ui.bar.shown, ui.passing]).toEqual([false, []]);
  });
});
