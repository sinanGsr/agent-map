// The flow map: what the analyzer produces, and the messages between the flow panel and its webview.
// Keep this file free of runtime imports so both sides can use it.
import type { Commit } from '../model/gitLog';
import type { LostCall } from '../model/lostCalls';
import type { PromptMove, PromptPlace } from '../model/promptSteps';
import type { ChatFromWebview, ChatToWebview } from './chat';
import type { FileState, TrailStep } from './messages';

export type Lane = 'db' | 'be' | 'fe';

export type NodeKind =
  | 'table' // DB: a table or collection
  | 'endpoint' // BE: an HTTP route or callable function
  | 'job' // BE: runs by itself (schedule, database trigger)
  | 'missing' // BE: the frontend calls it, but no code for it was found
  | 'external' // BE: a third-party API
  | 'api' // BE: an endpoint of an API outside of a project that has no backend itself
  | 'screen' // FE: a page or screen
  | 'file'; // Never from the analyzer: a changed file without a card, drawn in the close-up only

/** One visible piece of a screen, for the small preview on its card. */
export interface WireItem {
  kind: 'title' | 'text' | 'input' | 'button' | 'image' | 'list' | 'map' | 'tabs' | 'toggle' | 'chart';
  /** Text the user would see, when the code has it as a plain string. */
  label?: string;
}

/** A column of a table, or a field of a document. */
export interface Column {
  name: string;
  /** Short type as written in the code: "uuid", "text", "Int". */
  type?: string;
}

export interface FlowNode {
  id: string;
  lane: Lane;
  kind: NodeKind;
  label: string;
  /** Second line: route of a page, file of an endpoint. */
  sub: string;
  /** Box the node is drawn in, e.g. "Auth". */
  group: string;
  /** HTTP method, for endpoints. */
  method?: string;
  /** File key: "<root>/<path in root>". Empty when no file defines it (a missing endpoint). */
  file: string;
  line: number;
  /** Screens: what is on them, top to bottom. */
  wire?: WireItem[];
  /** Screens: drawn as a phone or as a browser window. */
  device?: 'phone' | 'browser';
  /** Tables. */
  columns?: Column[];
}

/** Which way data moves. read: towards the frontend. write: towards the database. */
export type FlowOp = 'read' | 'write' | 'both';

export interface FlowEdge {
  /** Always the side that starts the interaction: screen -> endpoint -> table, screen -> screen. */
  from: string;
  to: string;
  kind: 'call' | 'data' | 'nav';
  op: FlowOp;
  /** "code": found by reading the code. "ai": suggested by the user's AI. */
  source: 'code' | 'ai';
  /** Where in the code the link was seen. */
  file: string;
  line: number;
  why?: string;
}

export interface FlowRoot {
  /** Unique short name, first segment of every file key. */
  key: string;
  /** Detected stack, e.g. "Flutter", "Go". */
  stack: string;
}

export interface FlowGraph {
  roots: FlowRoot[];
  nodes: FlowNode[];
  edges: FlowEdge[];
  /**
   * File key -> nodes that run code from it, as positions in `ownerIds`. Lets an edit in
   * login_controller.dart light up "Login". Numbers, because shared files belong to hundreds of nodes.
   */
  owners: Record<string, number[]>;
  ownerIds: string[];
  fileCount: number;
  /** The project has no backend: what it calls runs elsewhere, and is drawn as an API instead of as "not found". */
  api?: {
    /** Where most of it runs, when the code says so: "api.example.com". */
    host?: string;
  };
  /** Set when the project has more files than are read: how many were read. */
  limit?: number;
  /** The language with the most files we cannot read, e.g. "Ruby". */
  unread?: { language: string; files: number };
}

/** A link suggested by an AI: node ids of the graph it was asked about. */
export interface AiLink {
  from: string;
  to: string;
  why: string;
}

/** A repository of the map, for the small graph in the corner. */
export interface GitRepo {
  name: string;
  branch?: string;
  /** Against the server, as of the last fetch. Missing: this branch is not on a server. */
  ahead?: number;
  behind?: number;
  /** Files with changes that are not committed. */
  changed: number;
  /** Their keys, as far as they are in a folder of the map. */
  uncommitted: string[];
  /** Newest first. `files` are file keys, `fileCount` counts all of them. */
  commits: (Omit<Commit, 'files'> & { files: string[]; fileCount: number })[];
}

export type FlowToWebview =
  | { type: 'graph'; graph: FlowGraph; aiLinks: number }
  | {
      type: 'activity';
      label: string | null;
      running: boolean;
      /** Keyed by file key. */
      files: Record<string, FileState>;
      latest: string | null;
      /** Every step in order, for replay. `path` is a file key. */
      trail: TrailStep[];
      /** Claude's work outside the chat is followed too. Missing: not known yet. */
      recording?: boolean;
      /** Which prompt this is, and whether there are others to go to. */
      prompt?: PromptPlace;
    }
  /** Show what depends on a file (from the editor or the Explorer). */
  | { type: 'impactFile'; file: string }
  | { type: 'busy'; text: string | null }
  | { type: 'git'; repos: GitRepo[] }
  /** Calls that matched a route before Claude's work, and match none now. */
  | { type: 'lostCalls'; calls: LostCall[] }
  /** Screens the user has tested, and whose code is still the same. */
  | { type: 'tested'; screens: string[] }
  /** The scan failed. Cleared by the next graph. */
  | { type: 'failed' }
  | ChatToWebview;

export type FlowFromWebview =
  | { type: 'ready' }
  | { type: 'open'; file: string; line: number }
  | { type: 'linkFolder' }
  | { type: 'connectAi' }
  | { type: 'recordingSetting' }
  | { type: 'refresh' }
  /** Open the page for reporting a project the map cannot read. */
  | { type: 'reportProject' }
  | { type: 'clearAi' }
  | { type: 'prompt'; go: PromptMove }
  /** Show a file next to how it was in the last commit. */
  | { type: 'compare'; file: string }
  | { type: 'test'; screen: string; done: boolean }
  | { type: 'dismissLost' }
  /** Put a card into the text box of the chat, without sending anything. `file`: where its code is. */
  | { type: 'askClaude'; name: string; file?: string }
  | ChatFromWebview;
