# Agent Map: codebase visualization for VS Code, Cursor and Claude Code

See how your code connects, and what Claude Code changes in it. Agent Map is a free, open source extension for VS Code and Cursor that turns your codebase into a live architecture diagram: database at the top, backend in the middle, screens at the bottom, with arrows for the data that flows between them.

![Codebase architecture diagram of a bookshop app in Agent Map: tables, routes and screens, with the checkout screen marked as edited](docs/map.png)

- **Understand a project** without reading all of it: click a screen to see its routes and tables.
- **Follow Claude Code** as it works: the cards it reads and edits light up, and you can replay each prompt.
- **Check before you ship:** impact analysis shows which screens a change may affect.

It runs on your computer: no account, no server, no telemetry.

> Early version. It reads code by patterns, so some links can be missing. [Report a problem](https://github.com/sinanGsr/agent-map/issues).

## Install
You need VS Code 1.90 or newer, or Cursor.

If you are reading this in the Extensions view, click **Install**. Otherwise:

1. Download the `.vsix` file from the [latest release](https://github.com/sinanGsr/agent-map/releases/latest).
2. In VS Code or Cursor, open the Command Palette (Cmd+Shift+P, or Ctrl+Shift+P on Windows and Linux) and run **Extensions: Install from VSIX…**. Pick the file.
3. Open your project and run **Agent Map: Open Map** from the Command Palette, or click the Agent Map icon in the sidebar.

To update, install the newer `.vsix` the same way, then run **Developer: Reload Window**. To remove it, first run **Agent Map: Turn Off Recording of Claude (Remove Hooks)** in each project where you turned it on, then uninstall it in the Extensions view.

## See what Claude Code does in other windows (optional)
This needs [Claude Code](https://claude.com/claude-code), and Node.js available as `node` in your terminal.

1. Click **Turn on recording** at the bottom left of the map.
2. Review the change to your Claude settings and confirm it.
3. Start a **new** Claude Code session in that folder and send a prompt.

The map opens by itself when you open a project. To turn that off, uncheck **Agent Map: Open On Startup** in the settings.

## Chat with Claude under the map
Type what you want changed in the box below the map and press **Enter**. Agent Map passes your text to the Claude Code installed on your computer, and an **AI agent** cursor shows on the map where it is reading and editing, down to the button or field when that is clear from the code.

- Claude Code does the work, with your account, settings and permissions. The first time, you confirm the folders it may work in, including the ones you added.
- When Claude needs your OK, the chat shows the change with **Allow** and **Deny**. You can also pick a mode: ask before edits, edit automatically, plan first, or auto.
- Below the text you choose the **model** and **effort**. The lists come from your own Claude Code.
- Type **/** for commands and **@** to mention a file. The paperclip attaches images and files; you can also paste an image. The button with a file name mentions the file or lines you have open.
- The clock opens earlier chats of this project. The ring shows how full the conversation is; **/compact** makes room.
- The cursor and popups are made on your computer from what Claude Code reports. They use no extra tokens.
- **Following AI agent** (bottom right) turns the moving map on and off.

This works without turning on recording. For Claude sessions you run elsewhere, turn on recording: the cursor then points at the card, not at the button.

## Using the map
- Run **Agent Map: Open Map** (or click the Agent Map icon in the sidebar). **?** at the bottom right lists all shortcuts. Click a card to light up its whole path, from table to screen, and to see where in the code each link comes from.
- Click a box title (or a folded box) to see only that part, e.g. "Auth". **Esc** goes back. **/** searches, **F** fits the map.
- Screens show their real titles, fields and buttons, and tables their columns, as far as the code spells them out.
- Zoomed out, only the main lines are drawn. Zoom in, hover a card or click **All arrows** for the rest. **Reset view** (or **R**) goes back to the start.
- Arrows point the way data moves: down is read, up is written.
- Dashed routes are calls the frontend makes for which no backend code was found.

## Impact analysis: what breaks if I change this?
- Click any card, then **What breaks if I change this?**. Or right-click a file in the Explorer or editor: **What Breaks If I Change This File?**
- After Claude has worked, **What may Claude's changes break?** (bottom bar) does the same for all files it changed.
- Affected screens and routes turn amber and are listed with the line of code that connects them. It says "may be affected": it follows links in the code, it does not run anything, and it cannot follow links the map missed.

## Replay what Claude Code did
Press play (or **Space**) at the bottom left to watch the last prompt step by step, or drag the slider. The AI agent cursor moves to each card Claude read or changed. For Claude sessions outside the map's chat this needs the hooks, see "How it learns what Claude does" below.

## Backend and frontend in different folders
Open both in one workspace, or click **Add folder** and pick the other one. Agent Map only reads added folders. If you use the chat, your Claude Code may also change files in them.

## Find missing links with AI
For links the code reader cannot find, **Find missing links** asks *your own* Claude Code (read-only, after you confirm), or copies the question so you can paste it into any other AI. Its links are drawn dashed, with the reason, and can be removed.

## Supported frameworks and databases
- Frontend: React, React Native, Next.js, Vue, Svelte, Flutter, Android, SwiftUI
- Backend: Express, Fastify, Hono, NestJS, Next.js routes, Firebase Functions, Go (chi, gin, echo, gorilla, net/http), FastAPI, Flask, Django, Spring, Laravel
- Data: SQL in code and migrations, Firestore, Realtime Database, Prisma, Drizzle, TypeORM, Sequelize, Mongoose, SQLAlchemy, Django, Eloquent, Supabase

It reads patterns, not meaning, so unusual code can be missed.

The earlier 3D view is still there: **Agent Map: Open 3D Map**.

## How it learns what Claude does
Run **Agent Map: Turn On Recording of Claude (Install Hooks)**. It shows the exact change to `.claude/settings.json` (or `settings.local.json`) as a diff and writes only if you confirm. The hook is a small Node script (`.claude/agent-map/hook.cjs`) that appends one line per prompt and tool call to `.claude/agent-map/events.jsonl`; the extension follows that file. Start a new Claude Code session afterwards. **Agent Map: Turn Off Recording of Claude (Remove Hooks)** takes them out again.

## Build it yourself
You need Node.js 20 or newer.

```bash
git clone https://github.com/sinanGsr/agent-map.git
cd agent-map
npm install
npm run build
```

Open the folder in VS Code and press **F5**. In the new window, open any project and run **Agent Map: Open Map**.

- `npm run watch`: rebuild on save (reload the test window with Cmd+R or Ctrl+R)
- `npm run typecheck` and `npm test`: run both before a pull request
- `npm run package`: build the `.vsix` file

`CLAUDE.md` describes how the code is organized and why.

## Privacy
Agent Map has no telemetry and makes no network requests itself. The log of Claude's activity stays in your project, in `.claude/agent-map/`. Only the chat and **Find missing links** send anything: they run your own Claude Code, after you confirm, and what you type and what it reads goes to Anthropic through your account.

## License
[MIT](LICENSE), by codeDemolish
