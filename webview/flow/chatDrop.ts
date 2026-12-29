// Files dragged onto the map or the chat. VS Code and Cursor hand a drag to a page like this one only
// while Shift is held; without it they show their own "open file" target. We can only tell the user.
import { h } from './dom';

export interface DropHost {
  /** From the desktop: only the content is known, not the path. */
  files(files: File[]): void;
  /** From the editor's own file list. */
  uris(uris: string[]): void;
}

const URI_LIST = 'application/vnd.code.uri-list';
const URLS = 'resourceurls';
/** A drag that leaves again this fast was taken away by the editor, not moved out by the user. */
const TAKEN_MS = 250;

export function urisOf(data: Pick<DataTransfer, 'getData'>): string[] {
  const list = data.getData(URI_LIST).split(/\r?\n/);
  let urls: unknown = [];
  try {
    urls = JSON.parse(data.getData(URLS) || '[]');
  } catch {
    // Another program's data under the same name.
  }
  const all = [...list, ...(Array.isArray(urls) ? urls : [])].filter((u): u is string => typeof u === 'string' && u.startsWith('file://'));
  return [...new Set(all)];
}

export function createDrop(host: DropHost): HTMLElement {
  const label = h('span');
  const el = h('div', { id: 'drop', 'aria-hidden': 'true' }, label);
  el.hidden = true;
  let since = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const show = (text: string, dropping: boolean) => {
    clearTimeout(timer);
    label.textContent = text;
    el.classList.toggle('on', dropping);
    el.hidden = false;
  };
  const hide = () => {
    clearTimeout(timer);
    el.hidden = true;
  };
  const wanted = (e: DragEvent) => !!e.dataTransfer && ['Files', URI_LIST, URLS].some((t) => e.dataTransfer!.types.includes(t));

  document.addEventListener('dragenter', (e) => {
    if (!wanted(e)) return;
    e.preventDefault();
    if (el.hidden || !el.classList.contains('on')) since = Date.now();
    show('Drop to add to your message', true);
  });
  document.addEventListener('dragover', (e) => {
    if (!wanted(e)) return;
    e.preventDefault(); // or the browser refuses the drop
    e.dataTransfer!.dropEffect = 'copy';
  });
  document.addEventListener('dragleave', (e) => {
    if (e.relatedTarget) return; // moved between two elements of this page
    if (Date.now() - since > TAKEN_MS) return hide();
    show('Hold Shift while you drag to drop it here', false);
    timer = setTimeout(hide, 4000);
  });
  document.addEventListener('drop', (e) => {
    if (!wanted(e)) return;
    e.preventDefault();
    hide();
    const uris = urisOf(e.dataTransfer!);
    if (uris.length) host.uris(uris);
    else host.files([...e.dataTransfer!.files]);
  });
  return el;
}
