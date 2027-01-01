import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ commands: {} as Record<string, any>, info: [] as string[], answer: async (): Promise<string | undefined> => undefined }));
vi.mock('vscode', () => ({
  Disposable: { from: () => ({ dispose() {} }) },
  Uri: class { constructor(readonly fsPath: string) {} },
  commands: { registerCommand: (id: string, f: any) => void (fake.commands[id] = f) },
  window: { showInformationMessage: (m: string) => (fake.info.push(m), fake.answer()) },
}));
import * as vscode from 'vscode';
import { registerHiddenCommands } from '../src/views/hiddenCommands';

let hidden: string[];
const uri = (p: string) => new (vscode.Uri as any)(p);
beforeEach(() => {
  hidden = [];
  fake.info = [];
  fake.answer = async () => undefined;
  const rel = (u: any) => (u.fsPath.startsWith('/app/') ? u.fsPath.slice(5) : undefined);
  registerHiddenCommands({ hidden: () => hidden, setHidden: async (h: string[]) => void (hidden = h), rel } as any, () => undefined);
});

it('hides a folder that holds hidden files, and Undo brings exactly those back', async () => {
  hidden = ['ios/a', 'web'];
  fake.answer = async () => 'Undo';
  await fake.commands['agentMap.hideFromMap'](uri('/app/ios'));
  expect(hidden).toEqual(['ios/a', 'web']);
});

it('an old Undo hides nothing again after "Show All Hidden"', async () => {
  hidden = ['ios/a'];
  fake.answer = async () => (await fake.commands['agentMap.showAllHidden'](), 'Undo');
  await fake.commands['agentMap.hideFromMap'](uri('/app/ios'));
  expect(hidden).toEqual([]);
});

it('says why nothing happens for a file of another folder', async () => {
  await fake.commands['agentMap.hideFromMap'](uri('/api/x.ts'));
  expect(hidden).toEqual([]);
  expect(fake.info).toEqual(['Agent Map can only hide files of the first workspace folder.']);
});

it('offers its commands only where they exist: they are not registered without a folder', () => {
  const { commandPalette } = JSON.parse(readFileSync('package.json', 'utf8')).contributes.menus;
  const when = (id: string) => commandPalette.find((m: any) => m.command === id)?.when;
  for (const id of Object.keys(fake.commands)) expect(['false', 'workspaceFolderCount != 0'], id).toContain(when(id));
});
