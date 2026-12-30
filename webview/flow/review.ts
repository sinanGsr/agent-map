// The change of one file, shown in the place of the map: what Claude wrote, with keep and discard.
//
// Only the lines near the window are elements of the page, so a file of 20,000 lines opens like a small one. All
// lines have the same height; that is what makes the place of each a simple multiplication.
import type { ChangedFile, ChangeText } from '../../src/shared/chat';
import { icon } from './chatIcons';
import { fill, h, type Child } from './dom';
import { firstChangedLine, firstRow, itemOf, itemsOf, nextFile, piecesOfRow, readDiff, sameRow, type Diff, type Item } from './reviewModel';

export interface ReviewHost {
  /** Ask the extension for the text of this file; null: the review was closed. */
  show(id: string | null): void;
  keep(ids: string[]): void;
  discard(ids: string[]): void;
  /** Open the real file in the editor, at a line. */
  open(file: string, line: number): void;
}
export interface Review {
  el: HTMLElement;
  /** Opens a file that waits for keep or discard. */
  open(id: string): void;
  close(): void;
  isOpen(): boolean;
  /** The list changed. When the open file is no longer in it, the next one is shown, or the map again. */
  files(files: ChangedFile[], busy: boolean): void;
  text(text: ChangeText): void;
}

/** Lines drawn above and below the window. */
const SPARE = 15;
/** A minified file can be one line of a megabyte. Nobody reads that far, and drawing it would hang. */
const LONGEST = 4000;
/** Marks in the strip at the right; more would only lie on top of each other. */
const MARKS = 300;

export function createReview(host: ReviewHost): Review {
  let files: ChangedFile[] = [];
  let busy = false;
  let id: string | null = null;
  let text: ChangeText | null = null;
  let diff: Diff | null = null;
  let items: Item[] = [];
  /** Lines (of the text before) inside folds that the user opened. */
  let opened = new Set<number>();
  /** The change the arrows stand on. */
  let at = 0;
  /** Where the last jump ended. Until the user scrolls away from there, `at` stays what the jump said. */
  let jumpedTo = -1;
  let lineHeight = 20;
  /** Had the focus before the review opened. */
  let cameFrom: Element | null = null;
  const drawn = new Map<number, HTMLElement>();

  // ---------- the parts that stay ----------

  const button = (label: string, title: string, act: () => void, ...children: Child[]) =>
    // A double click must not also keep the next file, which is shown after the first click.
    h('button', { type: 'button', title, 'aria-label': label, onclick: (e: MouseEvent) => e.detail < 2 && act() }, ...children);
  const arrow = (direction: string, label: string, key: string, act: () => void) =>
    h('button', { type: 'button', class: `r-arrow ${direction}`, title: key ? `${label} (${key})` : label, 'aria-label': label, onclick: act }, icon('chevron'));
  const back = button('Back to map', 'Back to map (Escape)', () => close(), icon('chevron'), h('span', {}, 'Back to map'));
  back.className = 'r-back';
  const title = h('h2', { class: 'r-name' });
  const facts = h('span', { class: 'r-facts' });
  const up = arrow('up', 'Previous change', 'p', () => step(-1));
  const down = arrow('down', 'Next change', 'n', () => step(1));
  const changeCount = h('span', { class: 'r-count', 'aria-live': 'polite' });
  const left = arrow('left', 'Previous file', '', () => turn(-1));
  const right = arrow('right', 'Next file', '', () => turn(1));
  const fileCount = h('span', { class: 'r-count' });
  const fileSteps = h('div', { class: 'r-steps', role: 'group', 'aria-label': 'Files' }, left, fileCount, right);
  const openFile = button('Open file', 'Open the file in the editor', () => {
    const file = current()?.file;
    if (file) host.open(file, diff ? firstChangedLine(diff) : 1);
  }, icon('file'), h('span', {}, 'Open file'));
  openFile.className = 'r-plain';
  const discard = button('Discard', '', () => id && host.discard([id]), icon('remove'), h('span', {}, 'Discard'));
  discard.className = 'r-discard';
  const keep = button('Keep', 'Keep this change', () => id && host.keep([id]), icon('check'), h('span', {}, 'Keep'));
  keep.className = 'r-keep';

  const banner = h('p', { class: 'r-banner', role: 'status' });
  const lines = h('div', { class: 'r-lines' });
  const scroller = h('div', { class: 'r-code', tabindex: 0, role: 'region', 'aria-label': 'Changed code' }, lines);
  const strip = h('div', { class: 'r-strip', 'aria-hidden': 'true' });
  const message = h('div', { class: 'r-message', role: 'status' });
  const body = h('div', { class: 'r-body' }, scroller, strip, message);
  const el = h('section', { id: 'review', hidden: true, tabindex: -1, 'aria-label': 'Review of a changed file' },
    h('header', { class: 'r-head' }, back, h('div', { class: 'r-title' }, title, facts),
      h('div', { class: 'r-tools' },
        h('div', { class: 'r-steps', role: 'group', 'aria-label': 'Changes in this file' }, up, changeCount, down),
        fileSteps, openFile, h('div', { class: 'r-decide' }, discard, keep))),
    banner, body);

  const current = () => files.find((f) => f.id === id);

  // ---------- header ----------

  function drawHead(): void {
    const file = current();
    const name = file?.name ?? '';
    const cutAt = name.lastIndexOf('/') + 1;
    fill(title, cutAt > 0 && h('span', { class: 'r-folder' }, h('bdi', {}, name.slice(0, cutAt))), h('b', {}, name.slice(cutAt)));
    title.title = name;
    const gone = !!text && !text.note && text.after === null;
    const state = gone ? 'deleted' : file?.state;
    fill(facts, state && h('span', { class: `r-state ${state}` }, state[0].toUpperCase() + state.slice(1)),
      file && h('span', { class: 'r-add', 'aria-label': `${file.added} lines added` }, `+${file.added}`),
      file && h('span', { class: 'r-del', 'aria-label': `${file.removed} lines removed` }, `−${file.removed}`));

    const place = files.findIndex((f) => f.id === id);
    fileSteps.hidden = files.length < 2;
    fill(fileCount, h('span', {}, 'File '), `${place + 1} of ${files.length}`);
    fileCount.title = `File ${place + 1} of ${files.length} that wait for keep or discard`;
    openFile.hidden = !file?.file || gone;

    const why = file?.stuck ?? (busy ? 'Claude is still working. You can discard this when it is done.' : '');
    discard.disabled = !file || !!why;
    discard.title = why || (file?.state === 'created' ? 'Discard: remove this new file' : 'Discard: put the file back as it was before Claude changed it');
    keep.disabled = !file;
    drawCount();
    holdFocus();
  }

  function drawCount(): void {
    const count = diff?.changes.length ?? 0;
    up.disabled = down.disabled = !count;
    const label = count ? `${at + 1} of ${count}` : 'No changes';
    // Written only when it is different: a screen reader says it aloud each time.
    if (changeCount.dataset.label !== label) fill(changeCount, count > 0 && h('span', {}, 'Change '), label);
    changeCount.dataset.label = label;
    changeCount.title = count ? `Change ${at + 1} of ${count} in this file` : '';
  }

  /** A button that gets disabled or hidden takes the focus with it, and the keys would stop working. */
  function holdFocus(): void {
    const now = document.activeElement as HTMLButtonElement | null;
    if (now && now !== el && el.contains(now) && (now.disabled || now.closest('[hidden]'))) focusCode();
  }
  const focusCode = () => (scroller.hidden ? el : scroller).focus({ preventScroll: true });

  // ---------- code ----------

  function drawBody(keepPlace: boolean): void {
    const empty = !!diff && !diff.rows.length;
    const say = !text ? 'Loading…' : text.note ?? (empty ? (text.after === null ? 'This file is gone, and it was empty before.' : 'This file is empty.') : '');
    message.hidden = !say;
    message.classList.toggle('waiting', !text);
    message.textContent = say;
    scroller.hidden = strip.hidden = !!say;
    const hint = say || !diff ? '' : text!.after === null ? 'This file was deleted. These are the lines it had.' : !diff.changes.length ? 'No line of this file is different.' : '';
    banner.hidden = !hint;
    banner.textContent = hint;
    clearLines();
    if (say || !diff) return;

    // The user's own font size; its line height is what every place on the page is computed from.
    lineHeight = Math.round((parseFloat(getComputedStyle(scroller).fontSize) || 13) * 1.55);
    scroller.style.setProperty('--row', `${lineHeight}px`);
    scroller.style.setProperty('--digits', String(Math.max(2, String(diff.rows.length).length)));
    lines.style.setProperty('--columns', String(Math.min(diff.width, LONGEST + 60) + 2));
    lines.classList.toggle('one', !text!.before || text!.after === null); // no need for two columns of numbers
    drawItems();
    if (!keepPlace) {
      scroller.scrollLeft = 0;
      jump(0);
    }
  }

  function drawItems(): void {
    clearLines();
    lines.style.height = `${items.length * lineHeight}px`;
    drawStrip();
    drawLines();
  }
  function clearLines(): void {
    drawn.clear();
    lines.replaceChildren();
  }

  function drawLines(): void {
    if (!diff || scroller.hidden) return;
    const from = Math.max(0, Math.floor(scroller.scrollTop / lineHeight) - SPARE);
    const to = Math.min(items.length, Math.ceil((scroller.scrollTop + scroller.clientHeight) / lineHeight) + SPARE);
    for (const [i, line] of drawn) {
      // A line that has the focus stays, or the keyboard would lose its place.
      if ((i >= from && i < to) || line.contains(document.activeElement)) continue;
      line.remove();
      drawn.delete(i);
    }
    const fresh = document.createDocumentFragment();
    let after = drawn.size ? Math.max(...drawn.keys()) : -1;
    for (let i = from; i < to; i++) {
      if (drawn.has(i)) continue;
      const line = lineOf(i);
      line.style.top = `${i * lineHeight}px`;
      drawn.set(i, line);
      // In reading order, so that a selection copies the lines in order too.
      if (i > after) {
        fresh.append(line);
        after = i;
      } else {
        const next = [...drawn].filter(([other]) => other > i).sort(([a], [b]) => a - b)[0];
        next && next[1].parentNode === lines ? lines.insertBefore(line, next[1]) : fresh.append(line);
      }
    }
    lines.append(fresh);
    markCurrent();
  }

  function lineOf(index: number): HTMLElement {
    const item = items[index];
    if ('from' in item) {
      const label = `${(item.to - item.from).toLocaleString('en')} unchanged lines`;
      return h('button', { type: 'button', class: 'r-line r-fold', title: 'Show these lines', 'aria-label': `Show ${label}`, onclick: () => unfold(item) }, h('span', {}, icon('chevron'), label));
    }
    const row = diff!.rows[item.row];
    const long = row.text.length > LONGEST;
    const code = h('code');
    let length = 0;
    for (const piece of piecesOfRow(diff!, item.row)) {
      const shown = piece.text.slice(0, LONGEST - length);
      length += shown.length;
      const kind = `${piece.kind === 'plain' ? '' : `t-${piece.kind}`}${piece.changed ? ' r-part' : ''}`;
      code.append(kind ? h('span', { class: kind.trim() }, shown) : shown);
      if (length >= LONGEST) break;
    }
    if (long) code.append(h('i', { class: 'r-more' }, ` … ${(row.text.length - LONGEST).toLocaleString('en')} more characters`));
    return h('div', { class: `r-line${row.sign === '+' ? ' add' : row.sign === '-' ? ' del' : ''}` },
      h('span', { class: 'r-gutter' }, h('i', { class: 'r-old' }, String(row.old ?? '')), h('i', { class: 'r-now' }, String(row.now ?? '')), h('i', { class: 'r-sign' }, row.sign === '-' ? '−' : row.sign)), code);
  }

  function unfold({ from, to }: { from: number; to: number }): void {
    for (let i = from; i < to; i++) opened.add(diff!.rows[i].old!);
    const place = topRow();
    const hadFocus = lines.contains(document.activeElement);
    items = itemsOf(diff!, opened);
    drawItems();
    putBack(place);
    if (hadFocus) focusCode();
  }

  /** The first line in the window, and how far it is scrolled out. */
  function topRow(): { row: number; rest: number } {
    const index = Math.min(items.length - 1, Math.floor(scroller.scrollTop / lineHeight));
    return { row: items[index] ? firstRow(items[index]) : 0, rest: scroller.scrollTop - index * lineHeight };
  }
  function putBack({ row, rest }: { row: number; rest: number }): void {
    scroller.scrollTop = itemOf(items, row) * lineHeight + rest;
    scrolled();
  }

  // ---------- going from change to change ----------

  function jump(to: number): void {
    const change = diff?.changes[to];
    at = change ? to : 0;
    // A few lines above the change stay in view: they say where in the code it is.
    scroller.scrollTop = change ? Math.max(0, itemOf(items, change.from) - 3) * lineHeight : 0;
    jumpedTo = scroller.scrollTop;
    drawLines();
    drawCount();
  }
  function step(by: number): void {
    const count = diff?.changes.length ?? 0;
    if (count) jump((at + by + count) % count);
  }

  function scrolled(): void {
    drawLines();
    if (!diff?.changes.length || Math.abs(scroller.scrollTop - jumpedTo) < 2) return;
    jumpedTo = -1;
    // Scrolled by hand: the arrows go on from the change that is in view.
    const row = firstRow(items[Math.min(items.length - 1, Math.floor(scroller.scrollTop / lineHeight) + 4)]);
    const next = diff.changes.findIndex((c) => c.to > row);
    const now = next < 0 ? diff.changes.length - 1 : next;
    if (now === at) return;
    at = now;
    markCurrent();
    drawCount();
  }

  function markCurrent(): void {
    const change = diff?.changes[at];
    for (const [i, line] of drawn) {
      const item = items[i];
      line.classList.toggle('on', !!change && 'row' in item && item.row >= change.from && item.row < change.to);
    }
  }

  /** Where the changes are in the whole file. */
  function drawStrip(): void {
    // One mark for all lines that fall on the same spot, red before green.
    const spots = new Map<number, { add: boolean; del: boolean }>();
    const size = Math.min(MARKS, items.length);
    items.forEach((item, i) => {
      const sign = 'row' in item ? diff!.rows[item.row].sign : ' ';
      if (sign === ' ') return;
      const spot = Math.floor((i / items.length) * size);
      const mark = spots.get(spot) ?? { add: false, del: false };
      mark[sign === '+' ? 'add' : 'del'] = true;
      spots.set(spot, mark);
    });
    // A file shorter than the window: the marks are beside their lines.
    const inner = h('div', { style: `height: min(100%, ${items.length * lineHeight}px)` });
    for (const [spot, { add, del }] of spots)
      inner.append(h('i', { class: add && del ? 'both' : add ? 'add' : 'del', style: `top: ${(spot / size) * 100}%; height: max(3px, ${100 / size}%)` }));
    strip.replaceChildren(inner);
  }
  strip.addEventListener('click', (e) => {
    const box = strip.firstElementChild!.getBoundingClientRect();
    scroller.scrollTop = ((e.clientY - box.top) / box.height) * lines.offsetHeight - scroller.clientHeight / 2;
  });

  // ---------- opening, switching, closing ----------

  function showFile(next: string): void {
    id = next;
    text = diff = null;
    items = [];
    opened = new Set();
    at = 0;
    drawBody(false);
    drawHead();
    host.show(next);
  }
  function turn(by: number): void {
    const place = files.findIndex((f) => f.id === id);
    const next = files[(place + by + files.length) % files.length];
    if (next && next.id !== id) showFile(next.id);
  }
  function open(next: string): void {
    if (el.hidden) cameFrom = document.activeElement;
    el.hidden = false;
    if (next !== id) showFile(next);
    focusCode();
  }
  function close(): void {
    if (el.hidden) return;
    // Only if the focus is still here: the user may be typing in the chat when the last file goes.
    const hadFocus = el.contains(document.activeElement) || document.activeElement === document.body;
    el.hidden = true;
    id = text = diff = null;
    items = [];
    clearLines();
    host.show(null);
    if (hadFocus && cameFrom?.isConnected) (cameFrom as HTMLElement).focus?.({ preventScroll: true });
    cameFrom = null;
  }

  el.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return; // the editor's shortcuts
    if (e.key === 'Escape') close();
    else if (e.key === 'n') step(1);
    else if (e.key === 'p') step(-1);
    else return;
    e.preventDefault();
    e.stopPropagation(); // the map has a use for Escape too
  });
  scroller.addEventListener('scroll', scrolled, { passive: true });
  // The window or the chat beside it got another size: more lines may fit.
  new ResizeObserver(drawLines).observe(scroller);

  return {
    el,
    open,
    close,
    isOpen: () => !el.hidden,
    files(next, working) {
      const old = files;
      files = next;
      busy = working;
      if (el.hidden || !id) return;
      if (current()) return drawHead();
      const other = nextFile(old, id, files);
      if (other) showFile(other);
      else close();
    },
    text(next) {
      if (el.hidden || next.id !== id) return;
      if (text && text.before === next.before && text.after === next.after && text.note === next.note) return;
      const old = scroller.hidden ? null : diff;
      const place = topRow();
      const hadFocus = el.contains(document.activeElement);
      text = next;
      diff = next.note ? null : readDiff(next, current()?.name ?? '');
      items = diff ? itemsOf(diff, opened) : [];
      const stays = !!old && !!diff?.rows.length;
      at = Math.min(at, Math.max(0, (diff?.changes.length ?? 0) - 1));
      drawBody(stays);
      if (stays) {
        jumpedTo = -1;
        // At the very top the user has not gone anywhere yet; new lines above must not push the view down.
        putBack(place.row || place.rest ? { row: sameRow(old.rows, place.row, diff!.rows), rest: place.rest } : place);
      }
      drawHead();
      if (hadFocus && (document.activeElement === el || !el.contains(document.activeElement))) focusCode();
    },
  };
}
