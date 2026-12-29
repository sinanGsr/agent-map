# Changelog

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
