# Agent Map: codebase visualization for VS Code, Cursor and Claude Code

See how your code connects, and what Claude Code changes in it. Agent Map is a free, open source extension for VS Code and Cursor that turns your codebase into a live architecture diagram: database at the top, backend in the middle, screens at the bottom, with arrows for the data that flows between them.

![Codebase architecture diagram of a bookshop app in Agent Map: tables, routes and screens, with the checkout screen marked as edited](docs/map.png)

- **Understand a project** without reading all of it: click a screen to see its routes and tables.
- **Ask Claude Code for changes** in the chat next to the map, and watch an "AI agent" cursor show where it works.
- **Follow and replay** what Claude read and changed, prompt by prompt.
- **Check before you ship:** impact analysis shows which screens a change may affect.

It runs on your computer: no account, no server, no telemetry.

> Early version. It reads code by patterns, so some links can be missing. [Report a problem](https://github.com/sinanGsr/agent-map/issues).

## Contents
[Install](#install) · [First steps](#first-steps) · [Chat with Claude](#chat-with-claude-next-to-the-map) · [Read the map](#read-the-map) · [What breaks?](#impact-analysis-what-breaks-if-i-change-this) · [Replay](#replay-what-claude-code-did) · [Other Claude sessions](#see-claude-sessions-from-other-windows) · [Problems](#if-something-does-not-work)

## Install
**You need:** VS Code 1.90 or newer, or Cursor. For the chat also [Claude Code](https://claude.com/claude-code), installed and signed in. The map works without it.

**VS Code**
1. Click the **Extensions** icon in the left bar.
2. Search for **Agent Map** by **codeDemolish** and click **Install**. Or open it in the [Marketplace](https://marketplace.visualstudio.com/items?itemName=codeDemolish.agent-map).

**Cursor**
1. Click **Extensions**, or press **Cmd+Shift+X** (Windows and Linux: **Ctrl+Shift+X**).
2. Search for **Agent Map** by **codeDemolish** and click **Install**.

**Not in the search results?** Install it from a file:
1. Open Agent Map on [Open VSX](https://open-vsx.org/extension/codeDemolish/agent-map) and click **Download**.
2. In the editor, press **Cmd+Shift+P** (Windows and Linux: **Ctrl+Shift+P**), type `Install from VSIX` and press Enter.
3. Pick the file you downloaded.
4. Press **Cmd+Shift+P** again and run **Developer: Reload Window**.

## First steps
1. Open your project folder: **File > Open Folder…**
2. The map opens by itself. If not, click the **Agent Map** icon in the left bar, then **Open Map**.
3. Click any screen, route or table. Everything connected to it lights up.
4. Is your backend in another folder? Click **Add folder** at the top right and pick it.
5. Type what you want changed in the chat at the right and press **Enter**.

You do not want the map to open by itself? Uncheck **Agent Map: Open On Startup** in the settings.

## Chat with Claude next to the map
You type, *your own* Claude Code does the work, and the map shows where.

![The chat: Claude asks before it adds a button to the bookings screen, and the cursor on the map says "Needs your OK"](docs/chat.png)

1. Click into the box at the bottom right and write what you want, for example: *Add a cancel button to the bookings screen*.
2. Press **Enter**. The first time, a window names the folders Claude Code may work in. Click **Start Claude Code**.
3. Watch the **AI agent** cursor. It moves to the screen, route or table Claude is working on, down to the button or field when that is clear from the code.
4. When Claude changes code, the map zooms in on that: the screen, and above it the routes and tables it is connected to, with what changed in them. Your map comes back when the work is done, or at once with **Show whole map** (Esc).
5. When the cursor turns yellow and says **Needs your OK**, look at the change in the chat and click **Allow** or **Deny**. If the map is hidden, a message tells you, and **Claude needs your OK** in the status bar brings you there.
6. When Claude starts several agents, each has its own cursor with its name and color, and the list above the text box shows what each one is doing.
7. When it says **Done**, the screen on the map already shows the change.
8. The bar in the text box shows how much of the 5-hour limit of your Claude plan is left. Point at it to see the weekly limit too. With an API key there is no such limit, and no bar.
9. Above the text box is a list of the files that changed. Click one to see the change in code, in the place of the map. The tick keeps it, the cross puts the file back as it was, with **Undo** if that was a mistake.

The list holds what Claude changed in this chat, with its edit tools or with a command such as `sed`. Changes by commands are found with Git, so they are missing in a folder without Git and for files Git ignores. Something else that writes files while a command runs, such as Claude in another window, can end up in the list too: look at the change before you discard it. Reloading the window empties the list: the changes themselves stay in your files.

A click on a changed card on the map shows its change as well, until you keep or discard it.

![The AI agent cursor on the new "Cancel booking" button](docs/cursor.png)

### The buttons of the chat box
![Choosing a model](docs/model.png)

| Button | What it does |
|---|---|
| **+** | Add images or files, mention a file, or go on in a terminal |
| **/** | List the commands of your Claude Code. You can also type `/` at the start |
| **File name** | Adds the file or the lines you have open in the editor |
| **Auto mode** | How careful Claude is. Auto mode is the default: Claude edits and runs commands without asking each time, and Claude Code checks for risky steps. Or choose ask before edits, edit automatically, plan first, or "My permissions", which uses your Claude Code settings. Your choice is kept per project |
| **Model name**, e.g. Opus 5.6 | Choose another model |
| **Effort**, e.g. Medium | Higher thinks longer and uses more of your plan |
| **Violet arrow** | Send. While Claude works, the square next to it stops it (or press **Esc**) |
| **Clock** (top right of the chat) | Open an earlier chat of this project |
| **+** (top right of the chat) | Start a new chat |
| **Panel** (top right of the chat) | Hide the chat. **Chat** at the top right of the map brings it back |
| **Ring with %** | How full the conversation is. `/compact` makes room |

### Add pictures and files
- **Paste:** copy a picture and press **Cmd+V** (or **Ctrl+V**) in the box.
- **Drag and drop a picture** from your computer onto the chat or the map.
- **Drag a file from the editor's own file list:** hold **Shift** while you drag. Without Shift, the editor opens the file instead: that is a rule of VS Code and Cursor.
- **Pick:** click **+**, then **Attach image or file…**
- **Mention:** type `@` and a few letters of the file name.

Drag the left edge of the chat to make it wider or narrower; double-click it for the normal width. **Following AI agent** (bottom right of the map) turns the moving map on and off.

**Does this cost extra tokens?** Your messages use your Claude plan as always. The cursor, the popups and the menus are made on your computer and use none. **Use ponytail** adds about 900 tokens of rules to the conversation, so that Claude writes less: worth it for bigger tasks, not for one-line changes.

## Read the map
- **Top to bottom:** database, backend, screens. Arrows point the way data moves: down is read, up is written.
- **Colors:** blue was read, orange edited, green created by Claude.
- **Dashed cards** are calls the frontend makes for which no backend code was found.
- Screens show their real titles, fields and buttons, and tables their columns, as far as the code spells them out.

| To do this | Do that |
|---|---|
| See what a card is connected to | Click it. The panel on the right links to the code |
| See only one flow | Double-click the card, or click a box title such as "Auth" |
| Go back | **Esc**, or **All** at the top left |
| Find something | **/**, then type |
| Move and zoom | Drag or scroll; pinch, or **+** and **−** |
| Fit the map, or start over | **F**, or **Reset view** (**R**) |
| See every line | **All arrows** at the top. Zoomed out, only the main ones are drawn |
| See all shortcuts | **?** at the bottom right |

## Impact analysis: what breaks if I change this?
1. Click a card, then **What breaks if I change this?** Or right-click a file in the Explorer or editor and choose **What Breaks If I Change This File?**
2. Affected screens and routes turn amber. The list on the right shows the line of code that connects them.
3. After Claude has worked, click **What may this prompt break?** in the bar below the map to do the same for all files it changed. Tick off each screen you have tested.

It says "may be affected": it follows links in the code, it does not run anything, and it cannot follow links the map missed.

## Replay what Claude Code did
Click **▶** at the bottom left of the map (or press **Space**) to watch the last prompt step by step, or drag the slider. To see an older prompt, click the **Agent Map** icon in the left bar and pick it from the list.

## See Claude sessions from other windows
Nothing to turn on. When Claude Code works in this folder, in a terminal or in Claude's own extension, the map shows it too: Agent Map reads the session files Claude Code keeps on your computer (`~/.claude/projects`). It changes nothing in them, nor in your Claude settings.

For these sessions the cursor points at the card, not at the button. To turn it off, uncheck **Agent Map: Record Claude** in the settings.

## Backend and frontend in different folders
Open both in one workspace, or click **Add folder** and pick the other one. Agent Map only reads added folders. If you use the chat, your Claude Code may also change files in them.

## Find missing links with AI
For links the code reader cannot find, **Find missing links** asks *your own* Claude Code (read-only, after you confirm), or copies the question so you can paste it into any other AI. Its links are drawn dashed, with the reason, and can be removed.

## Supported frameworks and databases
- Frontend: Next.js, React (React Router, TanStack Router, Remix, or a single `App`), React Native (React Navigation, Expo Router), Vue, Nuxt pages, SvelteKit pages, Angular, Flutter, Android (Compose, activities), SwiftUI
- Backend: Express, Fastify, Hono, NestJS, Next.js routes, Firebase Functions, Go (chi, gin, echo, gorilla, net/http), FastAPI, Flask, Django, Spring, Laravel
- Data: SQL in code and migrations, Firestore, Realtime Database, Prisma, Drizzle, TypeORM, Sequelize, Mongoose, SQLAlchemy, Django, Eloquent, Supabase

**Only in part**
- NestJS with TypeORM: repositories injected in a constructor are not followed to their table
- Django: function views work; class-based views, REST framework routers and `include()` prefixes do not
- Flask, Fastify and Laravel: prefixes given when a blueprint, plugin or group is registered are missed
- SQL in code counts only when its keywords are in capitals (`SELECT … FROM`)

**Not yet:** tRPC, GraphQL, the server side of Nuxt, SvelteKit and Remix, Knex, Kysely, GORM, Ruby on Rails, .NET, Rust, Astro.

It reads patterns, not meaning, so unusual code can be missed. Of a very large project, only the first 12,000 or so files are read; the bar below the map says so. To make room, right-click a folder you do not need and choose **Hide from Map**.

The earlier 3D view is still there: **Agent Map: Open 3D Map**.

## How it learns what Claude does
From the session files Claude Code writes for every project, in `~/.claude/projects`. Agent Map only reads them. Work done by Claude's subagents is not in there step by step.

**Optional: hooks.** Run **Agent Map: Record Claude with Hooks (Optional)** to have Claude Code report each step itself, subagents included. It shows the exact change to `.claude/settings.json` (or `settings.local.json`) as a diff and writes only if you confirm. The hook is a small Node script (`.claude/agent-map/hook.cjs`) that appends one line per prompt and tool call to `.claude/agent-map/events.jsonl`. **Agent Map: Remove Recording Hooks** takes them out again; do that before you uninstall Agent Map.

## If something does not work
| Problem | Try this |
|---|---|
| The map does not open | Press **Cmd+Shift+P** and run **Agent Map: Open Map**. A folder must be open |
| The map is empty | The app may be in another folder: click **Add folder**. Libraries, command line tools and [some frameworks](#supported-frameworks-and-databases) have nothing the map can draw yet; the chat still works |
| "Claude Code was not found" | [Install Claude Code](https://claude.com/claude-code), sign in once in a terminal, then send the message again |
| The button says "Choose model" | Click it and confirm. The list comes from your Claude Code, which has to start first |
| A new model is missing in the list | The chat uses the newest Claude Code it finds: in your terminal or in Claude's editor extension. Update one of them (`claude update`), then reload the window |
| A dropped picture opens in a tab | Drag it from Finder or Explorer. From the editor's own file list, hold **Shift** while you drag |
| A command such as `/login` does not work in the chat | Click **+**, then **Continue in terminal** |
| A link or screen is missing | Agent Map reads code by patterns and can miss some. [Report it](https://github.com/sinanGsr/agent-map/issues) |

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
Agent Map has no telemetry and makes no network requests itself. It reads Claude Code's session files on your computer to show Claude's work; with the optional hooks, a log is kept in your project, in `.claude/agent-map/`. Only the chat and **Find missing links** send anything: they run your own Claude Code, after you confirm, and what you type and what it reads goes to Anthropic through your account.

## License
[MIT](LICENSE), by codeDemolish
