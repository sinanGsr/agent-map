// The chat next to the map and the "AI agent" cursor: types shared by the extension and the webview.
// The user's own Claude Code does the work; these messages only carry what the user typed to it, and what it
// reports back. Agent Map itself writes a file in one case: the user discards a change. Keep this file free of imports.

/**
 * 'settings': no flag is passed, so the user's own Claude Code settings decide.
 * The others are Claude Code's own modes, chosen for the chat. The default is 'auto'.
 */
export type ChatMode = 'settings' | 'ask' | 'acceptEdits' | 'plan' | 'auto';

export interface ChatModel {
  /** What is passed to Claude Code: "opus". */
  value: string;
  /** Full id of the model behind it. */
  id: string;
  name: string;
  hint: string;
  /** Effort levels it supports; empty: no choice. */
  efforts: string[];
  /** Auto mode works with it. */
  auto: boolean;
}
export interface ChatCommand {
  /** Without the slash. */
  name: string;
  hint: string;
  args: string;
}
/** What the user's Claude Code offers. */
export interface ChatInfo {
  models: ChatModel[];
  commands: ChatCommand[];
}
/** An earlier conversation of this project. */
export interface ChatPast {
  id: string;
  title: string;
  /** Last use, ms since epoch. */
  at: number;
}
export interface ChatImage {
  /** "image/png" */
  type: string;
  /** Base64 */
  data: string;
}
/** The API takes 5 MB per image, counted as Base64. */
export const IMAGE_MAX_BYTES = 3.5 * 1024 * 1024;

export interface ChatQuestion {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: { label: string; description?: string }[];
}

/** One entry of the conversation. Sent again with the same id when it changes (streaming, status). */
export type ChatItem =
  /** `images`: how many were attached. The pictures themselves are not kept. */
  | { id: string; kind: 'user'; text: string; images?: number }
  /** Markdown. Grows while `streaming`. */
  | { id: string; kind: 'assistant'; text: string; streaming?: boolean }
  | {
      id: string;
      kind: 'tool';
      /** Claude Code's tool name: "Edit". */
      tool: string;
      /** What it works on: a short path, a command, a search pattern. */
      detail: string;
      /** File key, when the file belongs to the map. */
      file?: string;
      added?: number;
      removed?: number;
      status: 'running' | 'done' | 'failed';
      /** Short error text when failed. */
      error?: string;
    }
  /** Claude Code asks before it uses a tool, or asks the user a question. */
  | {
      id: string;
      kind: 'permission';
      tool: string;
      detail: string;
      /** The change or command in full, as far as useful (clipped by the host). */
      diff?: { before: string; after: string };
      command?: string;
      /** What the diff or command alone would hide: "Replaces all 7 places". */
      notes?: string[];
      /** Present for AskUserQuestion: show the options instead of Allow / Deny. */
      questions?: ChatQuestion[];
      status: 'waiting' | 'allowed' | 'denied';
    }
  | { id: string; kind: 'notice'; level: 'info' | 'error'; text: string };

/** A file Claude changed in this chat, until the user keeps or discards the change. */
export interface ChangedFile {
  /** Only means something to the extension: the webview never names a path to write to. */
  id: string;
  /** Short path for display: "server/routes/users.js". */
  name: string;
  /** File key, when the file belongs to the map. */
  file?: string;
  state: 'edited' | 'created' | 'deleted';
  /** Lines, compared with the file before Claude touched it. */
  added: number;
  removed: number;
  /** Why it cannot be discarded, in words for the user. Missing: it can. */
  stuck?: string;
}
/** The whole text of a changed file, before and after. */
export interface ChangeText {
  id: string;
  /** null: the file did not exist. */
  before: string | null;
  /** As it is on the disk now. null: it is gone. */
  after: string | null;
  /** Shown instead of the texts, e.g. "Too large to show." */
  note?: string;
}

export interface ChatStatus {
  /** Claude is working on a message. */
  busy: boolean;
  mode: ChatMode;
  /** Chosen here. '' = the user's Claude Code settings decide. */
  model: string;
  effort: string;
  /** Claude works by the rules of Ponytail: the smallest change that does the job. */
  ponytail: boolean;
  /** What Claude Code really uses, once it runs: full model id and effort level. */
  applied?: { model?: string; effort?: string };
  /** How full the conversation is, in percent. */
  context?: number;
}

/** An agent Claude started for a part of the work. Several work at the same time, each with a cursor of its own. */
export interface ChatAgent {
  id: string;
  /** What it is for, in Claude's words: "Add line to users routes". */
  name: string;
  /** Claude Code's type of agent: "general-purpose". */
  kind?: string;
  /** 0 to AGENT_COLORS - 1. The same in the chat and on the map: `data-agent` sets `--who` (flow.css). */
  color: number;
  status: 'running' | 'done' | 'failed';
  /** What it does now, in a few words. */
  doing?: string;
}
export const AGENT_COLORS = 6;

/** How much of the user's Claude plan is used. A limit that does not apply, or is not known, is missing. */
export interface ChatUsage {
  fiveHour?: UsageLimit;
  week?: UsageLimit;
}
export interface UsageLimit {
  /** Percent, 0 to 100. */
  used: number;
  /** When it starts again from 0, in milliseconds. */
  resetsAt: number;
}

/**
 * What Claude Code is doing right now, for the cursor. Derived from its event stream: costs no tokens.
 * A tool gives 'start' when Claude calls it and 'end' with the same id when it is finished.
 */
export interface AgentStep {
  id: string;
  /** Which agent does this: `ChatAgent.id`. Missing: Claude itself. Only Claude itself has 'think' and 'done'. */
  agent?: string;
  phase: 'start' | 'end';
  /** think: between tools. wait: needs the user's permission or answer. done: the whole turn is over. */
  action: 'think' | 'read' | 'search' | 'edit' | 'create' | 'run' | 'wait' | 'done';
  /** File key ("<root>/<path>"), when the step works on one file of the map. */
  file?: string;
  /** 1-based line of the change, when known. Tells routes in one file apart. */
  line?: number;
  /** edit/create: the text before and after (clipped), to find the button or field being changed. */
  before?: string;
  after?: string;
  added?: number;
  removed?: number;
  /** phase 'end': false when the tool failed or was denied. */
  ok?: boolean;
}

export type ChatToWebview =
  /** The whole conversation: when the webview (re)loads and after "new chat". */
  | { type: 'chat'; items: ChatItem[]; status: ChatStatus }
  /** Add this item, or replace the one with the same id. */
  | { type: 'chatItem'; item: ChatItem }
  | { type: 'chatStatus'; status: ChatStatus }
  | { type: 'agentStep'; step: AgentStep }
  /** All agents of the present work, also the finished ones, in the order they were started. Empty: none. Comes
      before the first step of a new agent. 'done' comes only after all of them are finished. */
  | { type: 'chatAgents'; agents: ChatAgent[] }
  /** Empty: not known, or no plan with limits (an API key). */
  | { type: 'chatUsage'; usage: ChatUsage }
  /** null: not known yet. */
  | { type: 'chatInfo'; info: ChatInfo | null }
  | { type: 'chatPast'; chats: ChatPast[] }
  /** Matches for an "@" mention. `text` is what to insert. */
  | { type: 'chatFiles'; query: string; files: { path: string; text: string }[] }
  /** The file or selection in the editor, offered as a mention. Empty name: none. */
  | { type: 'chatEditor'; name: string; text: string }
  /** Put this into the text box. */
  | { type: 'chatInsert'; text: string }
  | { type: 'chatImage'; image: ChatImage }
  /** All files that wait for keep or discard, oldest first. Sent whenever the list changes. */
  | { type: 'chatChanges'; files: ChangedFile[] }
  /** Answer to `chatChangeShow`, and again when a file on show changes. */
  | { type: 'chatChangeText'; text: ChangeText };

export type ChatFromWebview =
  /** The review of this file is open: send its text. null: it was closed. */
  | { type: 'chatChangeShow'; id: string | null }
  | { type: 'chatChangeKeep'; ids: string[] }
  /** Put the files back as they were before Claude touched them. */
  | { type: 'chatChangeDiscard'; ids: string[] }
  | { type: 'chatSend'; text: string; images?: ChatImage[] }
  | { type: 'chatStop' }
  | { type: 'chatNew' }
  | { type: 'chatMode'; mode: ChatMode }
  | { type: 'chatModel'; model: string }
  | { type: 'chatEffort'; effort: string }
  /** From the next message on, also in a conversation that has begun. */
  | { type: 'chatPonytail'; on: boolean }
  /** A menu that needs the models or commands was opened. */
  | { type: 'chatInfo'; /** Only if the user has agreed to Claude Code in this project before: no dialog. */ quiet?: boolean }
  | { type: 'chatPast' }
  /** Continue an earlier conversation. */
  | { type: 'chatResume'; id: string }
  | { type: 'chatFiles'; query: string }
  | { type: 'chatAttach' }
  /** Files dropped from the editor's own file list, as URIs. */
  | { type: 'chatDropped'; uris: string[] }
  /** Go on in a terminal, for what only works there. */
  | { type: 'chatTerminal' }
  /** Answer to a permission item. `answers`: question text -> chosen label(s), joined with ", ". */
  | { type: 'chatAnswer'; id: string; allow: boolean; answers?: Record<string, string> };
