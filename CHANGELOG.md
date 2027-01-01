# Changelog

## 0.0.17
- **Search finds what you see:** a text on a button or a field, a column of a table, or a file name, not only the names of cards
- **Ask Claude about this:** a button in the details of a card puts the card and its file into the text box of the chat. Nothing is sent until you do
- **Changed files that are not on the map are listed** below the screens a commit or a prompt may affect: settings, tests, migrations. Click one to compare or open it
- "3 calls without a backend match" can be clicked. "What may this prompt break?" now says that it is about the prompt shown on the map. The help (?) lists the newer functions
- **Keep and discard are more careful:** a file is no longer thrown away after only the case of its name was changed, or when a command moved it out of an ignored folder. What you discarded does not come back with a later discard, line ends are kept or the file says "not certain", links are not overwritten, and scripts can still be started after they were brought back
- **More routes and arrows are right:** prefixes of routers (Express, Fastify, FastAPI, Flask, Django), nested routes of React Router and go_router, NestJS repositories, Django class views. `'/boats/' + id` no longer goes to `/boats`, and a project in a folder called `app` no longer shows its helpers as screens. On some projects the links you let your AI find, and the ticks, have to be made once more
- Fixed: the map said "finished" while an agent in the background still worked, `/model` and other local commands counted as work, and the last files a command changed could be missing
- Fixed: the chat could be stopped while a background task worked, or stay "busy" after Claude had ended
- Fixed: many small things on the map, such as marks that came back after "Reset view", buttons cut off on a narrow map, lost keyboard focus and hard to read colors in the light high contrast theme

## 0.0.16
- **Warns about calls that lost their route:** when Claude is done and a screen calls an address that matched a route before, the status bar says "2 calls no longer match a route". Click it to see which screens, what they call and what they matched before. For projects with their backend on the map
- **Tick off the screens you tested:** "What may Claude's changes break?" has a box for each screen, and the status bar counts them. A tick goes away by itself when the code behind that screen changes again, also if that happened while the editor was closed
- **From prompt to prompt:** arrows beside the replay slider go to the previous and the next prompt, and "Latest" follows Claude again
- **Compare with the last commit:** for files with changes that are not committed, in the details of a card, during a replay and in the list of Claude's prompts. Also for what Claude changed in a terminal. Your own uncommitted edits are in the comparison too
- **Right-click a card to hide its file or folder,** with Undo
- Fixed: hidden folders came back when a folder around the project was added to the map

## 0.0.15
- **Git in the corner of the map:** the branch, how far it is from the server, and how many files are not committed. Unfold it for a small graph of the last commits. Click a commit, or "Not committed yet", and the map lights up the screens, routes and tables it is about. It only reads, and it updates by itself
- **How far a change reaches:** each file in the list of changes says how many screens it may affect. Click the number to see which
- **Replay shows where the edits are:** small colored marks under the slider
- **A better hint for a call without a route:** when a route with the same path exists for another method, the details say so
- Fixed: when the open folder is not a Git repository but holds some, what Claude changed through commands was not shown on the map

## 0.0.14
- Fixed: pages that only hand on a screen (`export { default } from '@/screens/Login'`) were missing from the map. So when Claude changed such a screen, the close-up showed a file name instead of the screen
- **RTK Query:** endpoints made with `createApi` and `injectEndpoints` are on the map, connected to the screens that use their hooks
- Links between screens written as `router.push({ pathname: '/boats' })` are found too

## 0.0.13
- **A view of its own for apps without a backend folder:** when the app only calls APIs, the map now shows those APIs instead of an empty database and "calls without a backend match". Each service has its own panel with its endpoints, how many screens use each, and arrows to those screens. Click an endpoint to see who calls it and where. Add the backend folder later and its routes and tables take their place
- Fixed: the map stayed empty for projects where a name such as `toString` stood in the place of an address

## 0.0.12
- **Use ponytail:** a switch in the text box. When it is on, Claude works by the rules of [Ponytail](https://github.com/DietrichGebert/ponytail): the smallest change that does the job, nothing nobody asked for. That can save tokens on bigger tasks. Only the rules are used: nothing is installed and no setting is changed. Off until you switch it on
- **The plan usage is a tiny bar now, and fills up:** it shows how much of the 5-hour limit is used instead of what is left. It turns orange at 75% and red at 90%; point at it to see when the limit starts again

## 0.0.11
- **The close-up now opens for every file:** when Claude changed a file that is no screen, route or table (a settings file, a test, a helper many screens share), the whole map stayed. Now that file is drawn with the change in it, connected to the screens and routes that use it

## 0.0.10
- **Several agents, several cursors:** when Claude starts agents for parts of the work, each gets a cursor of its own on the map, with its name and color. A list above the text box shows who is working, on what, and who is done
- Agents that go on in the background count as work: the map, "Working…" and the list of changes wait until the last one is done
- **The close-up opens for every change:** also when Claude edits with a command, the map zooms in on the changed screens, routes and tables and what they are connected to, from the first change on. With several agents it has room for the work of all of them
- **See what is left of your Claude plan:** a bar in the text box shows how much of the 5-hour limit is left, in percent, and when it starts again. The weekly limit joins it when less than a quarter is left
- **The list of changed files is no longer empty when Claude edits with commands:** newer versions of Claude Code often change files with `sed` or a script instead of the edit tool. Those files are now listed above the text box too, with the tick to keep and the cross to discard. This needs Git in the project
- **Click a changed card on the map** to see its change in code, also outside of the close-up
- Files that Claude deleted are in the list, marked "deleted", and can be brought back

## 0.0.9
- **Keep or discard what Claude changed:** after a chat, a list above the text box shows the changed files, each with a cross to discard and a tick to keep, and both for all of them at once. Discarding puts the file back exactly as it was and offers **Undo**; if you changed the file yourself since, you are asked first
- **See the change in code:** click a file in that list, or the changed card in the close-up, and the change is shown in the place of the map, with old and new lines, folded unchanged parts and colored code. Esc brings the map back
- **Close-up while Claude works:** when Claude changes code, the map zooms in on just that: the screen being changed, with the routes and tables it is connected to. When Claude moves on to the backend, that route appears above it with the changed code, then the table with its new columns. When the work is done, your map comes back as you left it. "Show whole map" (or Esc) brings it back earlier, and with "Follow AI agent" off it never leaves
- A new route is no longer mistaken for the route next to it, and a migration now points at the table it changes
- After an edit, the cursor always shows how many lines were changed

## 0.0.8
- The chat is now a panel at the right of the map. Drag its edge to resize it, or hide it to give the map all the room
- The map opens over the whole editor area instead of in a narrow column next to your other tabs
- The chat uses the newest Claude Code on your computer: the one in your terminal or the one inside Claude's own editor extension. Before, an old one in the terminal could hide new models such as Opus 5.6
- Drag a picture from Finder or Explorer onto the chat or the map: no Shift needed any more
- Recording is on by itself: the map shows what Claude Code does in the project, also from a terminal or Claude's own extension. It reads Claude Code's session files, so there are no hooks to install and no settings to change. To turn it off, uncheck **Agent Map: Record Claude**
- The chat starts in auto mode, so Claude no longer asks before every command. You are told once before it starts, and can choose another mode, which is now remembered
- Big projects no longer freeze: **Show everything** draws only what is on the screen, and zooming and moving stay smooth, also on slow laptops
- Flutter projects that export everything through one file no longer hang while reading, and no longer get an arrow from every screen to every route
- Routes are found whatever the router is called, for example `const r = express.Router()`
- After an edit only the changed files are read again, and the map uses much less memory
- Long answers, long chats and large changes no longer slow down the map. **Allow** can be clicked once the whole change is shown
- The model button and menu show the version, for example "Opus 5.6"

## 0.0.7
- Fewer wrong arrows: screens no longer link to a table just because a name is the same, saves through an ORM are drawn as writes, and a regex in the code no longer shifts arrows to another route
- Prisma tables renamed with `@@map` are drawn once, not twice
- More projects show up: React, Vue and React Native apps without a router, Expo Router, Remix, TanStack Router, and lazy routes in Vue and Angular
- When Claude needs your OK while the map is hidden, you get a message, and the status bar shows that Claude is working or waiting
- The Allow card says when an edit replaces every place of a text, when an existing file is overwritten that it cannot show, and when a command runs outside the sandbox
- Claude's work in added folders now shows in the replay, the prompt list and "What may Claude's changes break?"
- The map says when a project has too many files to read them all, and hiding folders makes room
- An empty map explains why it is empty

## 0.0.6
- Clearer chat box: add and commands on the left; mode, model, effort and send on the right
- Drop pictures, or files from the editor's file list, anywhere on the map while holding Shift
- The model you use is shown before the first message
- New step-by-step guide in the README

## 0.0.5
- The chat box can do more: choose the model and effort, run `/` commands, mention files with `@`, attach or paste images, and add the file or lines you have open
- Open and continue earlier chats of the project, or continue one in the terminal
- See how full the conversation's context is

## 0.0.4
- The map opens by itself when you open a project. To turn that off, uncheck **Agent Map: Open On Startup** in the settings
- Chat under the map: ask your own Claude Code for changes, with Allow and Deny, modes, stop and follow-ups
- An "AI agent" cursor shows on the map what Claude is working on, down to the button or field, with small popups
- The map fits itself again when the chat takes room, unless you moved it
- Claude Code's temporary save files no longer show up as deleted files

## 0.0.3
- Clearer description, README and keywords, so Agent Map is easier to find in the extension stores
- No changes to how the extension works

## 0.0.2
- Published as codeDemolish. If you installed 0.0.1, uninstall it first: editors see it as a different extension, and the two cannot run side by side

## 0.0.1
First public release.
- Map of your project: database, backend and screens, with arrows for the data that flows between them
- Live view and replay of what Claude Code reads and edits
- "What breaks if I change this?" for any card or file
