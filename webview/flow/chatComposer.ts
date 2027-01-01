// The text box with everything around it: attachments above, menus and buttons below.
import { IMAGE_MAX_BYTES, type ChatFromWebview, type ChatImage, type ChatInfo, type ChatPast, type ChatStatus, type ChatToWebview } from '../../src/shared/chat';
import { icon } from './chatIcons';
import { createMenu, type MenuRow } from './chatMenu';
import { ago, effortLabel, effortName, modelInUse, modelLabel, modelName as nameOf, MODES, searchCommands } from './chatModel';
import { commandRows, createSuggest } from './chatSuggest';
import { createUsage } from './chatUsage';
import { fill, h } from './dom';

export interface ComposerHost {
  post(msg: ChatFromWebview): void;
  draft(text: string): void;
  /** Earlier messages of this conversation, oldest first. */
  sent(): string[];
}

export interface Composer {
  el: HTMLElement;
  focus(): void;
  status(s: ChatStatus): void;
  onMessage(msg: ChatToWebview): void;
  /** Opens earlier chats: belongs to the head of the panel. */
  history: HTMLElement;
  /** Files dropped from the desktop. */
  drop(files: File[]): void;
}

export function createComposer(host: ComposerHost, draft: string): Composer {
  let status: ChatStatus = { busy: false, mode: 'auto', model: '', effort: '', ponytail: false };
  let info: ChatInfo | null = null;
  let past: ChatPast[] | null = null;
  let images: ChatImage[] = [];
  let editor = { name: '', text: '' };

  // ---------- text ----------

  const text = h('textarea', { rows: 1, 'aria-label': 'Message to Claude', spellcheck: 'false', 'aria-controls': 'c-suggest', 'aria-autocomplete': 'list' });
  text.value = draft;
  const suggest = createSuggest(text, (t) => {
    if (t.kind === '@') return host.post({ type: 'chatFiles', query: t.query });
    askInfo();
    showCommands(t.query);
  }, typed);
  const showCommands = (query: string) =>
    suggest.show('/', query, commandRows(searchCommands(info?.commands ?? [], query)), info ? 'No such command' : 'Asking Claude Code…');

  function submit(): void {
    const value = text.value.trim();
    if (!value && !images.length) return;
    host.post({ type: 'chatSend', text: value, ...(images.length ? { images } : {}) });
    images = [];
    drawImages();
    setText('');
    text.focus();
  }
  function setText(value: string): void {
    text.value = value;
    suggest.close();
    typed();
  }
  function typed(): void {
    host.draft(text.value);
    send.disabled = !text.value.trim() && !images.length;
    grow();
  }
  /** Put a mention where the caret is, with spaces around it. */
  function insert(what: string): void {
    const { selectionStart: from, selectionEnd: to, value } = text;
    const before = from > 0 && !/\s/.test(value[from - 1]) ? ' ' : '';
    text.setRangeText(`${before}${what} `, from, to, 'end');
    suggest.close();
    typed();
    text.focus();
  }
  let grownFor = '';
  /** As high as its text; CSS sets the limit. (`field-sizing` does this, but VS Code 1.90 lacks it.) */
  function grow(anew = false): void {
    // Only shrinking needs a fresh start, which lays out the box and the conversation above it once more.
    // Typing at the end is never that, except the first letter: it takes the place of the hint, which may be higher.
    if (anew || !grownFor || !text.value.startsWith(grownFor)) text.style.height = 'auto';
    grownFor = text.value;
    text.style.height = `${text.scrollHeight}px`;
  }
  text.addEventListener('input', () => {
    typed();
    suggest.update();
  });
  text.addEventListener('click', () => suggest.update());
  text.addEventListener('blur', () => suggest.close());
  // So that the buttons name the real model before the first message.
  text.addEventListener('focus', () => host.post({ type: 'chatInfo', quiet: true }), { once: true });
  text.addEventListener('keydown', (e) => {
    // Enter also picks a word in Japanese, Chinese and other input methods: that must not send.
    // 229 is the same signal from browsers that end the composition before the key event.
    if (e.isComposing || e.keyCode === 229) return;
    if (suggest.key(e)) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return recall(e);
    if (e.key !== 'Enter' || e.shiftKey) return;
    e.preventDefault();
    submit();
  });
  /** Arrow up in an empty box brings back earlier messages, as in a terminal. Never over a new draft. */
  function recall(e: KeyboardEvent): void {
    const sent = host.sent();
    const at = text.value ? sent.lastIndexOf(text.value) : sent.length;
    if (at < 0 || text.value.includes('\n')) return;
    const next = sent[at + (e.key === 'ArrowUp' ? -1 : 1)];
    if (next === undefined && (e.key === 'ArrowUp' || !text.value)) return;
    e.preventDefault();
    setText(next ?? '');
  }

  // ---------- images ----------

  const chips = h('div', { class: 'c-chips' });
  function drawImages(): void {
    chips.hidden = !images.length;
    fill(chips, ...images.map((img) => h('span', { class: 'c-image' },
      h('img', { src: `data:${img.type};base64,${img.data}`, alt: 'Attached image' }),
      h('button', { type: 'button', title: 'Remove', 'aria-label': 'Remove image', onclick: () => {
        images = images.filter((i) => i !== img);
        drawImages();
        typed();
        text.focus();
      } }, icon('remove')))));
  }
  function addImage(image: ChatImage): void {
    images = [...images, image];
    drawImages();
    typed();
  }
  function addFiles(files: Iterable<File>): boolean {
    let any = false;
    for (const f of files) {
      if (!/^image\/(png|jpeg|gif|webp)$/.test(f.type)) continue;
      any = true;
      if (f.size > IMAGE_MAX_BYTES) {
        hint('That image is too large. Images can have up to 3.5 MB.');
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => addImage({ type: f.type, data: String(reader.result).split(',')[1] });
      reader.readAsDataURL(f);
    }
    return any;
  }
  const note = h('div', { class: 'c-hint', role: 'alert' });
  note.hidden = true;
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  function hint(what: string): void {
    note.textContent = what;
    note.hidden = false;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => (note.hidden = true), 5000);
  }
  text.addEventListener('paste', (e) => {
    if (e.clipboardData && addFiles(e.clipboardData.files)) e.preventDefault();
  });

  // ---------- menus ----------

  /** Starts the user's Claude Code if it does not run yet, so only when a menu needs it. */
  const askInfo = () => host.post({ type: 'chatInfo' });
  const focus = () => text.focus();
  const chip = (cls: string, ...inside: (HTMLElement | SVGElement)[]) => h('button', { type: 'button', class: cls }, ...inside);

  const modeName = h('span');
  const mode = createMenu({
    button: chip('c-mode', modeName, icon('chevron')), label: 'Mode', picked: focus,
    rows: () => MODES.filter((m) => m.mode !== 'auto' || modelInUse(info, status)?.auto !== false).map((m) => ({ name: m.name, hint: m.hint, checked: m.mode === status.mode, pick: () => host.post({ type: 'chatMode', mode: m.mode }) })),
  });

  const modelName = h('span');
  const model = createMenu({
    button: chip('c-mode c-model', modelName, icon('chevron')), label: 'Model', picked: focus, opened: askInfo,
    rows: () => {
      if (!info) return [{ heading: 'Asking Claude Code for your models…' }];
      const pick = (value: string) => () => host.post({ type: 'chatModel', model: value });
      return [
        { heading: 'Model' },
        { name: 'Use my settings', hint: 'The model set in your Claude Code', checked: !status.model, pick: pick('') },
        ...info.models.map((m): MenuRow => {
          // "Default" keeps its name, or there would be two rows called Opus 5.6.
          const { name, hint } = m.value === 'default' ? m : nameOf(m);
          return { name, hint, checked: m.value === status.model, pick: pick(m.value) };
        }),
      ];
    },
  });

  const effortNameEl = h('span');
  const effort = createMenu({
    button: chip('c-mode', effortNameEl, icon('chevron')), label: 'Effort', picked: focus,
    rows: () => {
      const pick = (value: string) => () => host.post({ type: 'chatEffort', effort: value });
      return [
        { heading: 'Effort: higher thinks longer and uses more of your plan' },
        { name: 'Use my settings', checked: !status.effort, pick: pick('') },
        ...(modelInUse(info, status)?.efforts ?? []).map((e): MenuRow => ({ name: effortName(e), checked: e === status.effort, pick: pick(e) })),
      ];
    },
  });

  const attach = createMenu({
    button: chip('c-tool', icon('add')), label: 'Add', picked: focus,
    rows: () => [
      { name: 'Attach image or file…', hint: 'Or paste or drop an image', pick: () => host.post({ type: 'chatAttach' }) },
      { name: 'Mention a file', hint: 'Or type @', pick: () => { insertTrigger('@'); } },
      { name: 'Continue in terminal', hint: 'For what only works there, such as /login or /mcp', disabled: status.busy, pick: () => host.post({ type: 'chatTerminal' }) },
    ],
  });
  attach.button.title = 'Add images and files';
  attach.button.setAttribute('aria-label', attach.button.title);
  function insertTrigger(sign: '/' | '@'): void {
    if (sign === '/') text.setRangeText('/', 0, 0, 'end');
    else {
      const at = text.selectionStart;
      text.setRangeText(at > 0 && !/\s/.test(text.value[at - 1]) ? ' @' : '@', at, text.selectionEnd, 'end');
    }
    typed();
    setTimeout(() => { // after the menu has given the focus back
      text.focus();
      suggest.update();
    });
  }

  const history = createMenu({
    button: chip('c-tool', icon('clock')), label: 'Earlier chats', picked: focus,
    opened: () => host.post({ type: 'chatPast' }),
    rows: () => {
      if (!past) return [{ heading: 'Looking for earlier chats…' }];
      if (!past.length) return [{ heading: 'No earlier chats in this project' }];
      return [{ heading: 'Earlier chats in this project' }, ...past.map((c): MenuRow => ({ name: c.title, hint: ago(Date.now() - c.at), disabled: status.busy, pick: () => host.post({ type: 'chatResume', id: c.id }) }))];
    },
  });
  history.button.title = 'Earlier chats';
  history.button.setAttribute('aria-label', 'Earlier chats');

  const commands = h('button', { type: 'button', class: 'c-tool', title: 'Commands ( / )', 'aria-label': 'Commands', onclick: () => insertTrigger('/') }, icon('slash'));

  const editorName = h('span');
  const mentionEditor = h('button', { type: 'button', class: 'c-mode c-editor', onclick: () => insert(editor.text) }, icon('file'), editorName);
  mentionEditor.hidden = true;

  const usage = createUsage();
  const ponytail = h('button', { type: 'button', class: 'c-switch', role: 'switch', onclick: () => host.post({ type: 'chatPonytail', on: !status.ponytail }) }, h('i'), 'Use ponytail');
  ponytail.title = 'Claude aims for the smallest change that does the job. That can save tokens on bigger tasks; small ones may use a few more. Applies from your next message, best at the start of a chat.\nRules: Ponytail by Dietrich Gebert';
  const meter = h('span', { class: 'c-meter', role: 'img' });

  // ---------- frame ----------

  const send = h('button', { type: 'button', class: 'c-round c-send', title: 'Send (Enter)', 'aria-label': 'Send', onclick: () => submit() }, icon('send'));
  const stop = h('button', { type: 'button', class: 'c-round c-stop', title: 'Stop (Esc)', 'aria-label': 'Stop', onclick: () => {
    host.post({ type: 'chatStop' });
    text.focus(); // the button goes away
  } }, icon('stop'));
  const box = h('div', { class: 'c-box' }, suggest.el, chips, text, note,
    h('div', { class: 'c-tools c-plan' }, ponytail, h('span', { class: 'c-gap' }), usage.el),
    h('div', { class: 'c-tools' }, attach.el, commands, mentionEditor, h('span', { class: 'c-gap' }), meter),
    h('div', { class: 'c-tools' }, mode.el, model.el, effort.el, h('span', { class: 'c-gap' }), stop, send));
  // The whole box looks like the text field, so a click anywhere in it starts typing.
  box.addEventListener('mousedown', (e) => {
    if ((e.target as Element).closest('button, textarea, .c-menu')) return;
    e.preventDefault();
    text.focus();
  });
  let width = 0;
  new ResizeObserver(() => {
    if (text.clientWidth === width) return; // our own change of the height
    width = text.clientWidth;
    requestAnimationFrame(() => grow(true)); // not in here: that would be a loop of resizes
  }).observe(text);

  function draw(): void {
    stop.hidden = !status.busy;
    text.placeholder = status.busy ? 'Send a follow-up…' : 'Ask Claude to make changes…  / for commands, @ for files';
    const m = MODES.find((x) => x.mode === status.mode) ?? MODES[0];
    modeName.textContent = m.name;
    mode.button.title = m.hint;
    mode.button.setAttribute('aria-label', `Mode: ${m.name}`);
    modelName.textContent = modelLabel(info, status);
    model.button.title = 'Model';
    model.button.setAttribute('aria-label', `Model: ${modelName.textContent}`);
    effortNameEl.textContent = effortLabel(info, status);
    effort.el.hidden = !effortNameEl.textContent;
    effort.button.title = 'Effort';
    effort.button.setAttribute('aria-label', `Effort: ${effortNameEl.textContent}`);
    ponytail.setAttribute('aria-checked', String(status.ponytail));
    const c = status.context;
    meter.hidden = c === undefined;
    meter.title = `${c ?? 0}% of the context is used. /compact makes room.`;
    meter.setAttribute('aria-label', meter.title);
    meter.style.setProperty('--used', `${c ?? 0}%`);
    meter.classList.toggle('full', (c ?? 0) >= 80);
    fill(meter, h('i'), `${c ?? 0}%`);
    for (const menu of [mode, model, effort, attach, history]) menu.refresh();
  }

  drawImages();
  draw();
  send.disabled = !draft.trim();
  return {
    el: box,
    history: history.el,
    drop(files) {
      if (!addFiles(files)) hint('Only images can be dropped from outside the editor. Use + for other files.');
      text.focus();
    },
    focus,
    status(s) {
      status = s;
      draw();
    },
    onMessage(msg) {
      switch (msg.type) {
        case 'chatInfo':
          info = msg.info;
          draw();
          if (text.value.startsWith('/')) showCommands(text.value.slice(1, text.selectionStart));
          break;
        case 'chatUsage':
          usage.set(msg.usage);
          break;
        case 'chatPast':
          past = msg.chats;
          history.refresh();
          break;
        case 'chatFiles':
          suggest.show('@', msg.query, msg.files.map((f) => ({ name: f.path.slice(f.path.lastIndexOf('/') + 1), hint: f.path, text: f.text })), 'No file found');
          break;
        case 'chatEditor':
          editor = msg;
          mentionEditor.hidden = !msg.name;
          editorName.textContent = msg.name;
          mentionEditor.title = `Mention ${msg.name}`;
          break;
        case 'chatInsert':
          insert(msg.text);
          break;
        case 'chatImage':
          addImage(msg.image);
          break;
      }
    },
  };
}
