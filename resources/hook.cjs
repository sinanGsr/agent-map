#!/usr/bin/env node
// Agent Map hook for Claude Code. Installed by the VS Code command "Agent Map: Install Hooks".
//
// Claude Code runs this once per hook event and passes the event as JSON on stdin.
// We append ONE compact JSON line to events.jsonl next to this file; the Agent Map
// extension follows that file. Nothing else: no network, no dependencies.
//
// Rules this script must keep:
//  - Never print to stdout. For UserPromptSubmit, stdout is added to Claude's context.
//  - Always exit 0, even on bad input. A broken visualiser must never block the agent.
//  - Stay fast (well under 50 ms): no file reads except one existence check.
//  - Keep each line small (< 4 KB). Appends that small are atomic, so two Claude
//    sessions writing at the same time cannot interleave half-lines.
'use strict';
const fs = require('fs');
const path = require('path');

const LOG = path.join(__dirname, 'events.jsonl');
const ROTATE_BYTES = 8 * 1024 * 1024;

// If stdin never closes, give up rather than hang Claude.
setTimeout(() => process.exit(0), 2000).unref();

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('error', () => process.exit(0));
process.stdin.on('end', () => {
  try {
    const line = toLine(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (line) append(line);
  } catch {
    // Ignore: see rules above.
  }
  process.exit(0);
});

function toLine(e) {
  const ev = e.hook_event_name;
  const out = { v: 1, t: Date.now(), ev, s: e.session_id };

  if (ev === 'UserPromptSubmit') {
    out.prompt = clip(e.prompt, 300);
    out.transcript = e.transcript_path;
  } else if (ev === 'PreToolUse' || ev === 'PostToolUse') {
    const tool = e.tool_name;
    const input = e.tool_input || {};
    out.tool = tool;
    if (e.tool_use_id) out.id = e.tool_use_id;

    const file = input.file_path || input.notebook_path;
    if (typeof file === 'string') {
      out.file = path.resolve(e.cwd || process.cwd(), file);
      // Only Pre can tell "created" from "overwritten": after Write runs, the file exists either way.
      if (ev === 'PreToolUse' && tool === 'Write') out.existed = fs.existsSync(out.file);
    }

    // Rough line counts, later used for block height. A real diff would cost too much here.
    if (ev === 'PostToolUse') {
      if (tool === 'Edit') {
        out.add = lines(input.new_string);
        out.del = lines(input.old_string);
      } else if (tool === 'MultiEdit' && Array.isArray(input.edits)) {
        out.add = input.edits.reduce((n, x) => n + lines(x && x.new_string), 0);
        out.del = input.edits.reduce((n, x) => n + lines(x && x.old_string), 0);
      } else if (tool === 'Write') {
        out.add = lines(input.content);
      } else if (tool === 'NotebookEdit') {
        out.add = lines(input.new_source);
      }
    }
  } else if (ev !== 'Stop') {
    return null;
  }
  return JSON.stringify(out) + '\n';
}

function append(line) {
  try {
    // Keep the log bounded. The extension notices the shrink and keeps what it already read.
    if (fs.statSync(LOG).size > ROTATE_BYTES) fs.renameSync(LOG, LOG + '.1');
  } catch {
    // No log yet.
  }
  fs.appendFileSync(LOG, line);
}

function lines(s) {
  if (typeof s !== 'string' || s.length === 0) return 0;
  let n = 1;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
  return n;
}

function clip(s, max) {
  return typeof s === 'string' && s.length > max ? s.slice(0, max) : s;
}
