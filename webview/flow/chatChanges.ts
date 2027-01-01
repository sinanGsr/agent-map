// The bar above the text box: the files Claude changed, with a cross to discard and a tick to keep.
// It only asks: the extension owns the list, does the work, and sends the new list back.
import type { ChangedFile, ChatFromWebview } from '../../src/shared/chat';
import { icon } from './chatIcons';
import { fill, h } from './dom';

export interface ChangesHost {
  post(msg: ChatFromWebview): void;
  /** Show the change as code, in the place of the map. */
  review(id: string): void;
  /** Screens the file may affect; 0 when none were found. */
  reach(file: string): number;
  showReach(file: string): void;
  /** For screen readers. */
  announce(text: string): void;
  /** The element with the keyboard focus is about to disappear. */
  focusLost(): void;
}

export interface ChatChanges {
  el: HTMLElement;
  files(files: ChangedFile[]): void;
  /** Claude is working. */
  busy(on: boolean): void;
  /** The file whose change is on show now. */
  shown(id: string | null): void;
  redraw(): void;
}

// ---------- pure parts ----------

/** With more files than this the bar starts as one line. */
const OPEN_MAX = 4;
export const WAIT = 'Wait until Claude is done';

const count = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;
export const changedLine = (files: ChangedFile[]) => `${count(files.length)} changed`;

/** "server/routes/users.js" -> its name, and the folder to tell it from others with the same name. */
export function splitName(path: string): { name: string; folder: string } {
  const at = path.lastIndexOf('/');
  return { name: path.slice(at + 1), folder: path.slice(0, Math.max(at, 0)) };
}

/** What "Discard all" would do now. No ids: nothing, and the title says why. */
export function discardAll(files: ChangedFile[], busy: boolean): { ids: string[]; title: string } {
  if (busy) return { ids: [], title: WAIT };
  const ids = files.filter((f) => !f.stuck).map((f) => f.id);
  const stuck = files.length - ids.length;
  if (!ids.length) return { ids, title: files.length === 1 ? files[0].stuck! : 'None of these files can be discarded' };
  if (!stuck) return { ids, title: `Discard the changes in ${count(ids.length)}` };
  return { ids, title: `Discard the changes in ${ids.length} of ${count(files.length)}. ${stuck} cannot be discarded.` };
}

/** The user's choice wins; without one, a short list is open. */
export const isExpanded = (choice: boolean | undefined, files: number) => choice ?? files <= OPEN_MAX;

/** Where the focus goes when its row is gone: the next row that is still there, else the one before. */
export function neighbor(before: string[], after: string[], id: string): string | undefined {
  const left = new Set(after);
  const at = before.indexOf(id);
  return before.slice(at + 1).find((x) => left.has(x)) ?? before.slice(0, Math.max(at, 0)).reverse().find((x) => left.has(x));
}

/** Claude changed something, as opposed to: the user kept or discarded a file. */
export function hasNews(before: ChangedFile[], after: ChangedFile[]): boolean {
  const old = new Map(before.map((f) => [f.id, f]));
  return after.some((f) => {
    const o = old.get(f.id);
    return !o || o.added !== f.added || o.removed !== f.removed;
  });
}

// ---------- the bar ----------

/** So long "Discard all" waits for the second click. */
const CONFIRM_MS = 5000;
/** The last words of Claude and the last change arrive around the same time: say the summary after both. */
const SETTLE_MS = 800;

interface Row {
  el: HTMLElement;
  buttons: HTMLButtonElement[];
  update(file: ChangedFile): void;
}

export function createChanges(host: ChangesHost): ChatChanges {
  let files: ChangedFile[] = [];
  let busy = false;
  let onShow: string | null = null;
  /** Open or closed by the user; forgotten when the list is empty. */
  let choice: boolean | undefined;
  const rows = new Map<string, Row>();

  const list = h('ul', { id: 'c-changelist' });
  const words = h('span', { class: 'c-changed' });
  const total = h('span', { class: 'c-count' });
  const summary = h('button', { type: 'button', class: 'c-summary', 'aria-controls': 'c-changelist', onclick: () => {
    choice = !isExpanded(choice, files.length);
    draw();
  } }, icon('chevron'), words, total);
  const discardWords = h('span');
  const discard = h('button', { type: 'button', class: 'c-all c-discard', onclick: clickDiscardAll }, icon('remove'), discardWords);
  const keep = h('button', { type: 'button', class: 'c-all c-keep', onclick: () => host.post({ type: 'chatChangeKeep', ids: files.map((f) => f.id) }) },
    icon('check'), h('span', {}, 'Keep all'));
  const el = h('div', { class: 'c-changes', role: 'group', 'aria-label': 'Files Claude changed' },
    h('div', { class: 'c-changehead' }, summary, discard, keep), list);
  // Holding Enter clicks a button again and again: that would confirm a question, or go through the whole list.
  el.addEventListener('keydown', (e) => {
    if (e.repeat && e.key === 'Enter') e.preventDefault();
  });

  // ---------- "Discard all" asks once ----------

  let asking: string[] | null = null;
  let askTimer: ReturnType<typeof setTimeout> | undefined;
  function ask(ids: string[] | null): void {
    clearTimeout(askTimer);
    asking = ids;
    if (ids) askTimer = setTimeout(() => ask(null), CONFIRM_MS);
    drawDiscard();
  }
  function clickDiscardAll(e: MouseEvent): void {
    // The second half of a double-click is not an answer.
    if (e.detail > 1) return;
    const { ids } = discardAll(files, busy);
    if (!ids.length) return;
    if (asking) {
      ask(null);
      host.post({ type: 'chatChangeDiscard', ids });
    } else if (files.length === 1) host.post({ type: 'chatChangeDiscard', ids });
    else {
      ask(ids);
      host.announce(`Discard ${count(ids.length)}? Press again to discard, Escape to cancel.`);
    }
  }
  discard.addEventListener('blur', () => asking && ask(null));
  discard.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !asking) return;
    e.stopPropagation(); // only this question, nothing else that listens to Escape
    ask(null);
  });
  function drawDiscard(): void {
    const { ids, title } = discardAll(files, busy);
    discard.classList.toggle('asking', !!asking);
    discardWords.textContent = asking ? `Discard ${count(ids.length)}?` : 'Discard all';
    describe(discard, asking ? `${title}. Click again to discard.` : title, asking ? discardWords.textContent : 'Discard all changes');
    block(discard, !ids.length);
  }

  // ---------- rows ----------

  function createRow(id: string): Row {
    let file!: ChangedFile;
    const name = h('span', { class: 'c-name' });
    const folder = h('span', { class: 'c-folder' });
    const tag = h('span', { class: 'c-new' });
    const lines = h('span', { class: 'c-count' });
    const open = h('button', { type: 'button', class: 'c-change', onclick: () => host.review(id) }, name, folder, tag, lines);
    const reach = h('button', { type: 'button', class: 'c-reach', onclick: () => file.file && host.showReach(file.file) });
    const cross = h('button', { type: 'button', class: 'c-mark c-discard', onclick: (e: MouseEvent) => {
      // After the first click the next file moves up under the pointer: a double-click must not take that one too.
      if (e.detail > 1 || busy || file.stuck) return;
      host.post({ type: 'chatChangeDiscard', ids: [id] });
    } }, icon('remove'));
    const tick = h('button', { type: 'button', class: 'c-mark c-keep', onclick: () => host.post({ type: 'chatChangeKeep', ids: [id] }) }, icon('check'));
    return {
      el: h('li', {}, open, reach, cross, tick),
      buttons: [open, cross, tick],
      update(next) {
        file = next;
        const parts = splitName(file.name);
        name.textContent = parts.name;
        folder.textContent = parts.folder;
        tag.hidden = file.state === 'edited';
        tag.textContent = file.state === 'created' ? 'new' : 'deleted';
        tag.classList.toggle('gone', file.state === 'deleted');
        fill(lines, ...counts(file.added, file.removed));
        open.title = `Show the change in ${file.name}`;
        if (id === onShow) open.setAttribute('aria-current', 'true');
        else open.removeAttribute('aria-current');
        const screens = file.file ? host.reach(file.file) : 0;
        reach.hidden = !screens;
        reach.textContent = `${screens} ${screens === 1 ? 'screen' : 'screens'}`;
        describe(reach, `This change may affect ${reach.textContent}. Click to see which`, `${parts.name} may affect ${reach.textContent}: show them`);
        const why = busy ? WAIT : file.stuck;
        describe(cross, why ?? 'Discard this change', `Discard the changes in ${parts.name}`);
        block(cross, !!why);
        describe(tick, 'Keep this change', `Keep the changes in ${parts.name}`);
      },
    };
  }

  function draw(): void {
    el.hidden = !files.length;
    const open = isExpanded(choice, files.length);
    list.hidden = !open;
    summary.setAttribute('aria-expanded', String(open));
    words.textContent = changedLine(files);
    fill(total, ...counts(sum(files, 'added'), sum(files, 'removed')));
    describe(keep, `Keep the changes in ${count(files.length)}`, 'Keep all changes');
    drawDiscard();
    for (const f of files) {
      let row = rows.get(f.id);
      if (!row) rows.set(f.id, (row = createRow(f.id)));
      row.update(f);
    }
    // Only elements that are not in their place move: moving one drops its focus.
    files.forEach((f, i) => {
      const row = rows.get(f.id)!.el;
      if (list.children[i] !== row) list.insertBefore(row, list.children[i] ?? null);
    });
  }

  function setFiles(next: ChangedFile[]): void {
    const focused = document.activeElement as HTMLElement | null;
    const inBar = el.contains(focused);
    // The list grew past the limit while the user is in it: do not fold it away under them.
    if (list.contains(focused)) choice ??= true;
    if (!next.length) choice = undefined;
    const before = files.map((f) => f.id);
    const ids = next.map((f) => f.id);
    if (hasNews(files, next)) news = true;
    files = next;

    let goTo: HTMLElement | null | undefined = focused;
    for (const id of before) {
      if (ids.includes(id)) continue;
      const row = rows.get(id)!;
      const at = row.buttons.indexOf(focused as HTMLButtonElement);
      // The same button of the next row, so that several files can be kept with a few key presses.
      if (at >= 0) goTo = rows.get(neighbor(before, ids, id) ?? '')?.buttons[at];
      rows.delete(id);
      row.el.remove();
    }
    // Another set of files than the one the question was about: ask again.
    if (asking && asking.join() !== discardAll(files, busy).ids.join()) ask(null);
    draw();
    if (!inBar) return;
    if (!files.length || !goTo) host.focusLost();
    else if (document.activeElement !== goTo) goTo.focus();
  }

  // ---------- "3 files changed", said once when Claude is done ----------

  let news = false;
  let settle: ReturnType<typeof setTimeout> | undefined;
  function setBusy(on: boolean): void {
    if (on === busy) return;
    busy = on;
    clearTimeout(settle);
    if (on) {
      news = false;
      ask(null);
    } else settle = setTimeout(() => news && files.length && host.announce(changedLine(files)), SETTLE_MS);
    draw();
  }

  draw();
  return {
    el,
    files: setFiles,
    busy: setBusy,
    redraw: draw,
    shown(id) {
      if (id === onShow) return;
      onShow = id;
      draw();
      // Only the list itself scrolls: the bar is always in view.
      if (id) rows.get(id)?.el.scrollIntoView({ block: 'nearest' });
    },
  };
}

const sum = (files: ChangedFile[], key: 'added' | 'removed') => files.reduce((n, f) => n + f[key], 0);

export const counts = (added: number, removed: number) => [
  h('span', { class: 'add', role: 'img', 'aria-label': `${added} lines added` }, `+${added}`), ' ',
  h('span', { class: 'del', role: 'img', 'aria-label': `${removed} lines removed` }, `−${removed}`)];

function describe(button: HTMLElement, title: string, label: string): void {
  button.title = title;
  button.setAttribute('aria-label', label);
}
/** Not `disabled`: that would throw away the keyboard focus, and hide the reason from who has no mouse. */
const block = (button: HTMLElement, on: boolean) => button.setAttribute('aria-disabled', String(on));
