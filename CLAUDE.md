# Agent Map: VS Code extension

Helps a developer who uses Claude Code stay in control of their codebase. Git shows WHAT changed but not WHY, IN WHAT ORDER, or WHAT ELSE IS AFFECTED. Agent Map shows that live and visually, and it must stay lightweight.

## Working agreement (read first)
- The developer wants to **understand** this code, not just own it. Build in the stages below. **Stop after each stage**, summarize what changed and explain the key decisions and trade-offs in plain language.
- Prefer small, readable modules over clever code. Comment the *why*, not the *what*.
- Never add network calls, telemetry, an HTTP server or a CDN dependency. Two exceptions, asked for by the developer, both run the user's own `claude` CLI after a confirmation that names the folders: "Connect with AI" (read-only), and the chat next to the map (the user's own settings and permissions decide).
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
- `src/flow/` (no `vscode` import, unit-tested): `text.ts` (blank out comments/strings) → `extract.ts` (facts of one file, cached) → `resolve.ts` (imports) → `mounts.ts` (prefixes of routers) → `link.ts` (graph) → `groups.ts` (boxes); `paths.ts` (URL matching), `aiLinks.ts` (prompt + answer check), `scan.ts`/`worker.ts` (runs it all in a worker thread)
- Around the scan: `walk.ts` + `disk.ts` (list and read files), `changes.ts` (what the watcher saw, how long to wait), `jobs.ts` (one scan; answers "same" when nothing changed), `sight.ts` (which files a file sees; long lists are shared), `compact.ts` + `src/model/slices.ts` (memory, long work in pieces), `roots.ts` (folders → file keys)
- `src/sources/claudeCli.ts`: finds and runs the user's Claude Code: the newest of the terminal's and the one inside Claude's editor extension (an old one hides new models). `src/shared/flow.ts`: graph and message types
- `webview/flow/`: `layout.ts`, `impact.ts` (pure), `main.ts` (DOM cards + SVG lines); styles in `resources/flow.css`

### Chat and the "AI agent" cursor (on the flow map)
- `src/shared/chat.ts`: the contract. `src/chat/`: `protocol.ts` and `toolFacts.ts` (pure: Claude Code's stream-json lines → chat items and cursor steps), `session.ts` (the process), `chatService.ts` (conversation, confirmation, stop, idle end; outlives the webview)
- `chatAlert.ts`: status bar entry and message while the map is hidden (the webview is gone then, so it cannot tell)
- Also in `src/chat/`: `info.ts` (models and commands, asked from the CLI, never a fixed list), `history.ts` (earlier chats, read from `~/.claude/projects`), `mentions.ts`, `editorLink.ts` (open file, attachments)
- `webview/flow/chat*.ts`, `markdown.ts`: the chat UI, styles in `resources/chat.css`. A column at the right of the map tab (28%, resizable, can be hidden), not a VS Code side bar: extensions cannot set the width of those. In a tab under 620 px it goes below the map
- The map opens in the active editor group and makes other groups narrow (`FlowPanel.show`): it needs the width
- `chatDrop.ts`: VS Code and Cursor pass a drag to a webview only while Shift is held. Pictures from the desktop are kept without Shift by stopping the event before the editor's script sees it (`isPicture`); drags from the editor's own file list never reach us without Shift.
- The open file or selection is only offered as a button, never added by itself: that would cost tokens nobody asked for.
- `webview/flow/agent*.ts`: `agentTarget.ts` (step → card or piece of a screen), `agentQueue.ts` (pace), `agentTrail.ts` (steps from recorded activity), `agentWords.ts` are pure; `agentFollow.ts`, `agentCursor.ts`, `agent.ts` draw. Styles in `resources/agent.css`
- The chat starts in Claude Code's auto mode (the developer's choice). The confirmation before the first start says so; whoever weakens the default further must raise the confirmation key, so that everyone is asked again.
- Agent Map adds nothing to the prompt unless "Use ponytail" is on, and changes a file in one case only: the user discards a change of Claude, or undoes that (`src/chat/changes.ts`).
- Keep / discard: `changes.ts` (no `vscode`) must be certain of the text before an edit: every candidate is checked against the patch Claude Code reports (`originalFile` is often null), otherwise the file is listed as `stuck` and cannot be discarded. `put()` is the only place that writes, and looks at the disk once more first. `chatChanges.ts` is the list above the text box, `review.ts` + `reviewModel.ts` + `highlight.ts` + `textDiff.ts` show the change over the map (beside `#view`, which takes every wheel event for itself). The cursor is computed from the event stream, so it costs no tokens.
- Changes by commands: Claude Code often edits through Bash (`sed`, scripts) and reports no file then. `src/chat/commandFiles.ts` (no `vscode`) notes the commit and the uncommitted texts before a message goes out, and after a command asks Git what is different. A file counts only if its ctime falls in the time a command ran. Read-only Git, never a stash or a commit. `commandSteps.ts` (pure) makes `agentStep` pairs of them (ids `cmd-…`), one per changed place, so cursor and close-up treat them like edits of a tool. When several agents run commands at once, only a command that names the file tells whose change it was; otherwise it is nobody's.
- Ponytail (`src/chat/ponytail.ts`): only the rules of the plugin, as `--append-system-prompt`. Claude Code records the system prompt of a conversation, so without `--system-prompt-snapshot off` the switch does nothing in a chat that has begun (`knowsOption`: older versions lack the flag and would not start). It is part of `launch` in `ensure`, so a change restarts the process before the next message. Measured: the cache keeps working, about 900 tokens more per conversation, and no saving on tiny tasks: do not promise one.
- Plan usage (`chatUsage.ts` in the webview, `parseUsage`/`parseLimits` in `info.ts`): asked from the CLI with `get_usage` at its start and after each turn (no tokens), and read from `rate_limit_event`. The first counts to 100, the second to 1.
- Agents (`src/chat/agents.ts`, pure): Claude Code starts them in the background, and its `result` comes while they still work. So the turn, `busy` and the look at the files go on until the last agent is done and Claude has answered to that (`resting`, `untold`, `awaitsWake` in `protocol.ts`; `test/fixtures/twoAgents.jsonl` is a real recording). Steps carry `agent`; `chatAgents` always comes before the first step of a new agent. On the map: `agentRoster.ts` (pure) and `agentTeam.ts`, at most 6 cursors, and they never move the camera. In the chat: `chatAgents.ts`. Color: `data-agent` sets `--who`.
- Close-up: from the first edit until 4 s after "done", the map draws only the changed cards and what they are connected to, with the normal layout. `closeup.ts` (pure: edits + graph → node ids, computed anew each time, because a scan can change ids), `agentWork.ts` (pure: the edits so far, also those the queue left out), `closeupCards.ts` (route with code, table with marked columns; its heights must match `resources/closeup.css`), `closeupMotion.ts`. `main.ts` keeps the user's own view aside (`mapBefore`) and `turnTo` is the only way in and out. Not while the user has something selected, is replaying, or just moved the map; "Follow" off turns it off.
- A changed file without a card (settings, tests, a helper of many screens) gets one in the close-up only: `withFiles` in `closeup.ts`, kind `file`, id `be:file <key>`, in `CloseUp.files` and `.uses`, never in the graph. In the agent, ask `targetFor`, not `targetOf`: it knows these cards.
- Git corner: `src/sources/git.ts` (no `vscode`, read-only; `repoDirs` also finds repositories one level inside a folder that is none, and `commandFiles.ts` needs that too), `src/gitCorner.ts` (only while the map is visible, woken by Git's own files, never polled), `webview/flow/git.ts` + `gitLanes.ts` (pure). It is no Git client: a click on a commit shows its cards through the impact view (`ImpactOf` kind `commit`). Anything that changes a repository stays with Source Control.
- `webview/flow/hints.ts` (pure): screens a file may affect, a route with the same path but another method, the marks under the replay slider. All say "may" or "exists, but for", never "safe", "unused" or "broken".
- Lost calls (`src/model/lostCalls.ts`, pure): the graph before Claude's work against the one after it. `CallWatch` lives in `flowPanel.ts`, as the webview is gone while hidden. Nothing is said while Claude works, and after it one more scan is awaited. Never where `graph.api` or `graph.limit` is set.
- Tested screens (`src/checklist.ts`, no `vscode`): a tick is kept with a hash of all code behind the screen. The webview draws only what the host answers, and a new webview gets the ticks only after a scan and a `check()`: a stale tick is a false statement.
- Prompts beside the slider: `src/model/promptSteps.ts` (pure) and `webview/flow/promptSteps.ts`. Only the last change set of the list means "follow along".
- Compare with the last commit: `src/sources/committed.ts` (no `vscode`) and `src/views/compare.ts`. It says "last commit", never "Claude's changes": Git does not know who changed something.
- Panels that are drawn anew with every message use `refill` (`dom.ts`), not `fill`: it keeps the keyboard focus. Search is `webview/flow/search.ts` (pure).
- Hiding from the map: `webview/flow/cardMenu.ts` (pure) says what a right-click offers (no tables, no folder like `src` or `screens`), `src/flow/hiding.ts` turns file keys into stored paths and back.
- To see the close-up without VS Code, bundle `webview/flow/main.ts`, fake `acquireVsCodeApi`, and post `graph`, `activity` and `agentStep` messages.
- If it is unclear which button an edit is about, point at the card: a wrong pointer is worse than a vague one.
- With the hooks installed they report the chat's session too, so the chat must not feed the change sets itself (steps would double).

## Core design: the flow map
- Three bands, top to bottom: database (cylinders), backend (routes, jobs), frontend (screens). Arrows point the way data moves: read = down, write = up.
- Links are traced function by function, not file by file. Otherwise one shared `api.ts` would connect every screen to every route.
- A method name found in more than `MANY` files through a barrel (`load`, `build`) is followed only into classes the file names (`namedClasses`). Before, every screen got an arrow to every route.
- ORM models count only where the file can see the model (`modelIn` in `link.ts`): a name alone is no evidence. `test/flowAccuracy.test.ts` has every arrow that was once wrong: add to it before fixing one.
- Paths in change sets are relative to the first folder; a file of another folder is `../api/x.ts` (`toProjectRelative`).
- Regex-based on purpose (small, all languages alike). A wrong arrow is worse than a missing one: on a tie between routes, draw nothing. Calls without a route stay visible as dashed "not found" nodes.
- No backend in the project (`findApi` in `link.ts`: fewer than one route per 10 calls): `graph.api` is set, calls become `api` nodes instead of `missing`/`external` (same `miss:` ids, so AI links keep working), one box per foreign host, no empty database band, and with up to 60 calls every arrow is drawn (`fewCalls` in `main.ts`). Arrows between screens are off there until the user turns them on.
- A page that only hands on a screen (`export { default } from '@/screens/Login'`): `bodyOf` in `link.ts` finds the file with the code. The node keeps the id of the route file, but its `file` is the screen's, so clicks and Claude's edits land on it.
- RTK Query (`src/flow/rtkQuery.ts`): each endpoint is a unit of its own, also known by its hooks (`Unit.also`), and the `createApi(…)` around them is none.
- Zoomed out, only the main lines are drawn (box to box, the strongest per box: `mainLines`); zooming in, hovering or "All lines" shows the rest. "Reset view" (R) restores the first view.
- Screens are drawn as a phone or browser with the real titles, fields and buttons from the code (`wire.ts` per file, unfolded through components in `link.ts`, drawn by `webview/flow/preview.ts`). Tables list their columns (`columns.ts`).
- Above 70 nodes, boxes fold into single cards; click one to see only its flow. A click on a card lights up its whole path.
- Replay: the panel sends the current change set's `trail`; `main.ts` shows the state after step k and moves the agent cursor. Its timer exists only while playing (idle CPU stays ~0).
- Impact (`webview/flow/impact.ts`, pure): walks the links backwards from a node, a file (`graph.owners`: file → the nodes that run it) or Claude's changed files. Always worded "may be affected". A miss is worse here than elsewhere, so tables passed to a helper by name (`usePaged('trips')`) are resolved at the caller (`tableParams` in `extract.ts`).
- Speed: measured, the cost was painting in the webview, not our code, so a native (C++) rewrite would not help. Rules that keep it fast: camera changes go through `move()` (one update per frame, `will-change` only while moving); never set a CSS variable on `#view` or `#world` per frame (it restyles every card); no transitions on cards or lines; lit lines live in their own SVG (`#lit`); `.device` uses `content-visibility`.
- Big maps (over 300 cards or 1,000 lines, `webview/flow/bigMap.ts`): only cards near the window are elements (`shelf.ts`); from far away everything is painted on a canvas (`picture.ts`); `visible.ts` finds what is in view. So `cardEls` holds only cards in the page: use `cardsById` to ask if a card exists and `big.element(id)` to get its element. Never loop over all cards to touch the DOM.
- `Curve.d` is computed when read: read it only for lines that are drawn. Do not change a scene after `layout()`; its routes are kept.
- Measure with a generated project of 10,000 files and the CPU slowed down 6 times. No step may cost "screens × files": barrel files make every file see every other one.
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
- DEFAULT: Claude Code's session files in `~/.claude/projects/<encoded path>/*.jsonl` (`src/sources/transcripts.ts` tails them, `src/model/transcript.ts` turns lines into events). On by default (`agentMap.recordClaude`), read-only, nothing to install. The chat's own sessions are skipped (`ownSession`): it reports its steps itself.
- OPTIONAL, used instead when installed (`AgentService.chooseSource`, never both, or steps double): Claude Code hooks (UserPromptSubmit, PreToolUse, PostToolUse, Stop). The command "Agent Map: Record Claude with Hooks (Optional)" adds them to the project's `.claude/settings.json` after confirmation. The hook script is a tiny dependency-free Node script that appends one JSON line per event to `.claude/agent-map/events.jsonl` (under 50 ms). The extension follows this file.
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
5. ◐ Done on the flow map: replay, impact ("what breaks"). Also lost calls, tested screens, compare with the last commit. Still to do: unreviewed tracking.
6. ✅ Transcripts (now the default source). Still to do: performance test on a generated 10,000-file repo, README with GIF.
