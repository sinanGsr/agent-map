// Earlier conversations of this project. Claude Code keeps them in ~/.claude/projects, one file each;
// they are only read here, to list them and to show one that is continued.
import { open, readdir, stat, type FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import type { ChatItem, ChatPast } from '../shared/chat';
import { Protocol } from './protocol';
import { isObject, objects, str, type Json, type ToolEnv } from './toolFacts';

const MAX_SESSIONS = 40;
const HEAD = 128 * 1024;
const TAIL = 64 * 1024;
/** Long conversations: the end is what the user wants to go on with. */
const MAX_TRANSCRIPT = 4 * 1024 * 1024;
const MAX_ITEMS = 200;
const TITLE_MAX = 90;
/** Claude Code writes this down as a message of the user when they press Stop. */
const INTERRUPTED = '[Request interrupted by user';
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** `dir`: the real path of the folder Claude Code runs in. */
export const folderOf = (dir: string) => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'), 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));

/** Newest first. */
export async function pastChats(dir: string): Promise<ChatPast[]> {
  const folder = folderOf(dir);
  const names = (await readdir(folder).catch(() => [])).filter((n) => n.endsWith('.jsonl') && ID.test(n.slice(0, -6)));
  const files = await Promise.all(names.map(async (n) => ({ n, at: (await stat(path.join(folder, n)).catch(() => undefined))?.mtimeMs ?? 0 })));
  files.sort((a, b) => b.at - a.at);
  const chats = await Promise.all(files.slice(0, MAX_SESSIONS).map(async ({ n, at }) => {
    const file = path.join(folder, n);
    // A picture in the first message can be longer than the piece that is normally enough.
    const title = titleOf(await part(file, 'ends').catch(() => '')) || titleOf(await part(file, 'head').catch(() => ''));
    return title ? [{ id: n.slice(0, -6), title, at }] : []; // nothing was ever asked in it
  }));
  return chats.flat();
}

export async function loadChat(dir: string, id: string, env: ToolEnv, prefix: string): Promise<ChatItem[]> {
  if (!ID.test(id)) throw new Error('unknown conversation');
  return itemsOf(await part(path.join(folderOf(dir), `${id}.jsonl`), 'tail'), env, prefix);
}

/** 'ends': the beginning and the end, enough for a title. The cut lines in between do not parse and are skipped. */
async function part(file: string, what: 'ends' | 'head' | 'tail'): Promise<string> {
  const f = await open(file, 'r');
  try {
    const { size } = await f.stat();
    if (what === 'tail') return await read(f, Math.max(0, size - MAX_TRANSCRIPT), Math.min(size, MAX_TRANSCRIPT));
    if (what === 'head') return size <= HEAD + TAIL ? '' : await read(f, 0, Math.min(size, MAX_TRANSCRIPT)); // a short one was read completely
    if (size <= HEAD + TAIL) return await read(f, 0, size);
    return `${await read(f, 0, HEAD)}\n${await read(f, size - TAIL, TAIL)}`;
  } finally {
    await f.close();
  }
}

async function read(f: FileHandle, at: number, length: number): Promise<string> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await f.read(buf, 0, length, at);
  return buf.toString('utf8', 0, bytesRead);
}

function* messages(text: string): Generator<Json> {
  for (const line of text.split('\n')) {
    let m: unknown;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    if (isObject(m)) yield m;
  }
}

/** The name the user gave it, else the one Claude Code made up, else the first prompt. */
export function titleOf(text: string): string {
  let custom = '';
  let ai = '';
  let first = '';
  for (const m of messages(text)) {
    if (m.type === 'custom-title') custom = str(m.customTitle) ?? custom;
    else if (m.type === 'ai-title') ai = str(m.aiTitle) ?? ai;
    else if (!first) first = promptOf(m)?.text ?? '';
  }
  const title = (custom || ai || first).replace(/\s+/g, ' ').trim();
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title;
}

/** What the user typed in this line, if it is a prompt at all. */
export function promptOf(m: Json): { text: string; images: number } | undefined {
  if (m.type !== 'user' || m.isMeta === true || m.isSidechain === true || m.isCompactSummary === true || !isObject(m.message)) return undefined;
  const content = m.message.content;
  const blocks = objects(content);
  if (blocks.some((b) => b.type === 'tool_result')) return undefined;
  const raw = str(content) ?? blocks.map((b) => (b.type === 'text' ? str(b.text) ?? '' : '')).join('\n');
  const command = /<command-name>([^<]*)<\/command-name>/.exec(raw);
  if (command) return { text: `${command[1]} ${/<command-args>([^<]*)<\/command-args>/.exec(raw)?.[1] ?? ''}`.trim(), images: 0 };
  // A command typed after "!". Its output comes as a message of the user too.
  const shell = /^\s*<bash-input>([\s\S]*?)<\/bash-input>/.exec(raw);
  if (shell) return { text: `! ${shell[1].trim()}`, images: 0 };
  // What the editor or Claude Code added around the prompt was not typed by the user.
  const text = raw.replace(/<(ide_\w+|system-reminder|local-command-\w+|bash-std\w+|task-notification)>[\s\S]*?<\/\1>/g, '').trim();
  if (text.startsWith(INTERRUPTED)) return undefined;
  const images = blocks.filter((b) => b.type === 'image').length;
  return text || images ? { text, images } : undefined;
}

/** The saved lines have the same form as the live ones, so the same code reads them. */
export function itemsOf(text: string, env: ToolEnv, prefix: string): ChatItem[] {
  const protocol = new Protocol({ ...env, read: () => undefined }, prefix); // the files have changed since
  const items = new Map<string, ChatItem>();
  const take = (events: ReturnType<Protocol['line']>) => {
    for (const e of events) if (e.type === 'item') items.set(e.item.id, e.item);
  };
  let n = 0;
  for (const m of messages(text)) {
    if (m.isSidechain === true) continue;
    const prompt = promptOf(m);
    if (prompt) {
      const id = `${prefix}user-${++n}`;
      items.set(id, { id, kind: 'user', text: prompt.text, ...(prompt.images ? { images: prompt.images } : {}) });
    } else if (m.type === 'assistant' || m.type === 'user') take(protocol.parsed(m));
  }
  take(protocol.close());
  return [...items.values()].slice(-MAX_ITEMS);
}
