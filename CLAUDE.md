# Agent Map: VS Code extension

Helps a developer who uses Claude Code stay in control of their codebase. Git shows WHAT changed but not WHY, IN WHAT ORDER, or WHAT ELSE IS AFFECTED. Agent Map shows that live and visually, and it must stay lightweight.

## Working agreement (read first)
- The developer wants to **understand** this code, not just own it. Build in the stages below. **Stop after each stage**, summarize what changed and explain the key decisions and trade-offs in plain language.
- Prefer small, readable modules over clever code. Comment the *why*, not the *what*.
- Never add network calls, telemetry, an HTTP server or a CDN dependency. Two exceptions, asked for by the developer, both run the user's own `claude` CLI after a confirmation that names the folders: "Connect with AI" (read-only), and the chat under the map (the user's own settings and permissions decide).
- Never write to the user's `.claude/settings.json` (or any setting) without showing the exact change and getting confirmation in VS Code.

## Commands
- `npm run build`: bundle to `dist/` (esbuild: `extension.js`, `flowWorker.js`, `flow.js` (flow map webview), `webview.js` (3D map webview))
- `npm run watch`: rebuild on save
- `npm run typecheck`: tsc for the extension (`tsconfig.json`) and the webview (`webview/tsconfig.json`)
- `npm test`: vitest unit tests in `test/`
- Release: raise `version` in `package.json`, add it to `CHANGELOG.md`, commit, then `git tag v0.0.6 && git push origin main v0.0.6`. `.github/workflows/publish.yml` tests, builds and publishes it (the stores trust that file name: do not rename it)
- Run in VS Code: press **F5** ("Run Agent Map"), then in the new window run **Agent Map: Open** from the Command Palette.

## Layout
- `src/extension.ts`: activation, command registration (activates after startup and opens the map, unless `agentMap.openOnStartup` is off)
- `src/agentService.ts`: UI-independent state: change sets, file index, workspace watcher, watcher attribution
- `src/mapPanel.ts`: the webview panel, CSP, host⇄webview messaging (full sync on `ready`, then debounced deltas)
- `src/model/`: pure logic, no `vscode` import, unit-tested: `tree.ts`, `events.ts` (JSONL parsing), `changeSets.ts` (grouping), `exclude.ts`. Plus `workspaceScan.ts` (uses vscode)
- `src/sources/`: `eventsFollower.ts` (tails events.jsonl), `fileIndex.ts` (file list + deltas), `hooks/settingsMerge.ts` (pure), `hooks/installHooks.ts` (diff + confirm flow)
- `src/views/changeSetsView.ts`: sidebar tree of change sets and their numbered trail
- `src/shared/messages.ts`: message types shared by host and webview (no imports)
- `resources/hook.cjs`: the hook script, copied into the project's `.claude/agent-map/` on install. Changing its output format means users must reinstall, so keep the `v` field and stay backward compatible
- `webview/`: browser code. `main.ts` (wiring, 3D/2D switch, replay; builds the tree from the flat file list)
  - 3D (default): `graphLayout.ts` (pure, deterministic balloon-tree layout), `graph3d.ts` (three.js view: nodes, branches, lit branches, stars, labels, picking, camera, on-demand loop), `trail3d.ts` (trail tube, agent probe, ripples), `replay.ts` (pure: activity after k steps)
  - 2D (fallback, and when WebGL is missing): `treemap.ts` (pure layout), `floor2d.ts` (canvas renderer)
- Planned: `src/sources/` (transcript, git), `src/parsers/` (imports per language)

### Flow map (the default view, `Agent Map: Open`)
- `src/flowPanel.ts`: panel and messaging. `src/flowService.ts`: roots (workspace + linked folders), worker, watcher, AI links. `src/views/flowCommands.ts`: "Link folder" and "Connect with AI"
- `src/flow/` (no `vscode` import, unit-tested): `text.ts` (blank out comments/strings) → `extract.ts` (facts of one file, cached) → `resolve.ts` (imports) → `link.ts` (graph) → `groups.ts` (boxes); `paths.ts` (URL matching), `aiLinks.ts` (prompt + answer check), `scan.ts`/`worker.ts` (runs it all in a worker thread)
- `src/sources/claudeCli.ts`: runs the user's Claude Code. `src/shared/flow.ts`: graph and message types
- `webview/flow/`: `layout.ts`, `impact.ts` (pure), `main.ts` (DOM cards + SVG lines); styles in `resources/flow.css`

### Chat and the "AI agent" cursor (on the flow map)
- `src/shared/chat.ts`: the contract. `src/chat/`: `protocol.ts` and `toolFacts.ts` (pure: Claude Code's stream-json lines → chat items and cursor steps), `session.ts` (the process), `chatService.ts` (conversation, confirmation, stop, idle end; outlives the webview)
- `chatAlert.ts`: status bar entry and message while the map is hidden (the webview is gone then, so it cannot tell)
- Also in `src/chat/`: `info.ts` (models and commands, asked from the CLI, never a fixed list), `history.ts` (earlier chats, read from `~/.claude/projects`), `mentions.ts`, `editorLink.ts` (open file, attachments)
- `webview/flow/chat*.ts`, `markdown.ts`: the chat UI, styles in `resources/chat.css`
- `chatDrop.ts`: VS Code and Cursor pass a drag to a webview only while Shift is held; we can only show a reminder.
- The open file or selection is only offered as a button, never added by itself: that would cost tokens nobody asked for.
- `webview/flow/agent*.ts`: `agentTarget.ts` (step → card or piece of a screen), `agentQueue.ts` (pace), `agentTrail.ts` (steps from recorded activity), `agentWords.ts` are pure; `agentFollow.ts`, `agentCursor.ts`, `agent.ts` draw. Styles in `resources/agent.css`
- Agent Map edits nothing and adds nothing to the prompt. The cursor is computed from the event stream, so it costs no tokens.
- If it is unclear which button an edit is about, point at the card: a wrong pointer is worse than a vague one.
- With the hooks installed they report the chat's session too, so the chat must not feed the change sets itself (steps would double).

## Core design: the flow map
- Three bands, top to bottom: database (cylinders), backend (routes, jobs), frontend (screens). Arrows point the way data moves: read = down, write = up.
- Links are traced function by function, not file by file. Otherwise one shared `api.ts` would connect every screen to every route.
- ORM models count only where the file can see the model (`modelIn` in `link.ts`): a name alone is no evidence. `test/flowAccuracy.test.ts` has every arrow that was once wrong: add to it before fixing one.
- Paths in change sets are relative to the first folder; a file of another folder is `../api/x.ts` (`toProjectRelative`).
- Regex-based on purpose (small, all languages alike). A wrong arrow is worse than a missing one: on a tie between routes, draw nothing. Calls without a route stay visible as dashed "not found" nodes.
- Zoomed out, only the main lines are drawn (box to box, the strongest per box: `mainLines`); zooming in, hovering or "All lines" shows the rest. "Reset view" (R) restores the first view.
- Screens are drawn as a phone or browser with the real titles, fields and buttons from the code (`wire.ts` per file, unfolded through components in `link.ts`, drawn by `webview/flow/preview.ts`). Tables list their columns (`columns.ts`).
- Above 70 nodes, boxes fold into single cards; click one to see only its flow. A click on a card lights up its whole path.
- Replay: the panel sends the current change set's `trail`; `main.ts` shows the state after step k and moves the agent cursor. Its timer exists only while playing (idle CPU stays ~0).
- Impact (`webview/flow/impact.ts`, pure): walks the links backwards from a node, a file (`graph.owners`: file → the nodes that run it) or Claude's changed files. Always worded "may be affected". A miss is worse here than elsewhere, so tables passed to a helper by name (`usePaged('trips')`) are resolved at the caller (`tableParams` in `extract.ts`).
- Speed: measured, the cost was painting in the webview, not our code, so a native (C++) rewrite would not help. Rules that keep it fast: camera changes go through `move()` (one update per frame, `will-change` only while moving); never set a CSS variable on `#view` or `#world` per frame (it restyles every card); no transitions on cards or lines; lit lines live in their own SVG (`#lit`); `.device` uses `content-visibility`.
- Opening: `src/flow/graphCache.ts` keeps the last graph in the extension's storage and shows it until the fresh scan arrives. The worker survives 5 minutes after the panel closes.
- AI links are stored in `workspaceState`, drawn dashed violet with their reason, and can be removed.

## Earlier design (parked, `Agent Map: Open 3D Map`): "code constellation" (3D graph) with a 2D floor fallback
- The workspace is a 3D branching graph: folders are hubs, files sit around them on a sphere, sub-folders grow outwards in cones. Layout is O(n) and deterministic (same repo, same shape), not force-directed. Each top-level folder is a branch with its own soft cool hue.
- Cheap by construction: all nodes are ONE `THREE.Points` draw call and all edges ONE `LineSegments` call, with custom shaders (depth fade, glow). Touched files are a second small Points layer ("stars", min 14 px on screen so they are never lost). 10,000 files set up in ~60 ms.
- The agent is visible as it works: a probe flies along arcs from step to step (chasing the newest step), the trail tube grows behind it with light flowing old → new, changed files ripple, the current file pulses, and the branches from the root to every touched file light up in their state color.
- Replay: scrub or play (Space) a change set step by step; the map shows its state after step k.
- Camera: orbit, Shift-drag pan, scroll zoom; click a folder to fly in, F frames the agent's files, Esc / double-click empty space for the overview. "Follow" glides to each new step but backs off for 4 s after the user moves the camera.
- IDLE: the requestAnimationFrame loop runs only while something moves and for 20 s after agent activity; then it stops (idle CPU ~0). Render nothing while the panel is hidden (`retainContextWhenHidden: false`).
- 2D floor (treemap) stays available via the 3D/2D switch and is used automatically when WebGL is unavailable.
- Right-click stays VS Code's context menu (OrbitControls' right-drag pan is disabled on purpose).

## Understanding features (the main point)
1. **Change sets per prompt:** the Claude Code `UserPromptSubmit` hook starts a change set labelled with the prompt (first ~80 chars). Sidebar: "Add booking cancellation: read 6, edited 3, created 1, +2 links".
2. **Ordered trail with reasons:** numbered steps per change set, drawn in 3D as a numbered path. Attach Claude's short explanation from the transcript where available.
3. **Impact:** files that import a changed file are highlighted amber ("may be affected").
4. **Review state:** changed or created files are "unreviewed" until the diff is opened or "Mark reviewed" is clicked. Status bar: "Agent Map: 7 unreviewed". Persist in `workspaceState`.
5. Click opens the file. Shift-click opens `vscode.diff` against the file's state at the start of the change set (snapshot on first touch; fall back to git HEAD).

## Data sources
- PRIMARY: Claude Code hooks (UserPromptSubmit, PreToolUse, PostToolUse, Stop). The command "Agent Map: Install Hooks" adds them to the project's `.claude/settings.json` after confirmation. The hook script is a tiny dependency-free Node script that appends one JSON line per event to `.claude/agent-map/events.jsonl` (under 50 ms). The extension follows this file.
- FALLBACK: follow the newest transcript in `~/.claude/projects/<encoded-workspace-path>/*.jsonl` and extract tool_use events and assistant text.
- `FileSystemWatcher` for create, change and delete (catches edits made outside the agent).
- Built-in Git extension API (`vscode.git`) for HEAD and diffs.
- Import links: cheap regex parsers (Dart, TS/JS, Python, Kotlin, Swift), pluggable. Parse lazily and only re-parse changed files.

## Visual language
Untouched nodes: soft, low-saturation teal→indigo by branch (never warm: warm reads as a state). Blue = read, orange = edited, green = created, red = deleted, violet = the agent (probe + trail), white star = file open in the editor, amber outline = impacted (Stage 5), small dot = unreviewed (Stage 5). Star size = lines changed (log scale). The current agent file pulses with a sonar ring. The camera follows gently (toggleable).

## Performance budget (must meet)
- Activation only after startup (`onStartupFinished`). Under 100 ms added to VS Code startup.
- Floor layout for 10,000 files under 300 ms. Send the webview only diffs (debounce 150 ms).
- Idle CPU close to 0%. `.vsix` under 2 MB. three.js bundled by esbuild; strict CSP with a nonce.

## Stages
1. ✅ Scaffold + 2D floor of the workspace + click to open + active-editor highlight.
2. ✅ Hook installer + events.jsonl reader + change sets in a sidebar view + activity colors on the floor + FileSystemWatcher (incremental tree updates instead of full rescans).
3. ✅ 3D constellation view (whole repo as a graph), agent probe + trail + ripples, lit branches, replay, follow camera, idle stop. 2D floor kept as fallback.
4. ✅ Flow map: DB → BE → FE from the code, multi-folder, agent activity on the cards, connect with AI. Now the default view.
5. ◐ Done on the flow map: replay, impact ("what breaks"). Still to do: unreviewed tracking, diff on shift-click.
6. Transcript fallback, performance test on a generated 10,000-file repo, README with GIF.
