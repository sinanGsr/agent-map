// Files dragged onto the map or the chat. VS Code and Cursor take a drag away from a page like this one to
// open the file, unless Shift is held. Pictures from the desktop we keep, see `isPicture`. A drag from the
// editor's own file list never reaches us without Shift; for other files we can only tell the user.
import { h } from './dom';

export interface DropHost {
  /** From the desktop: only the content is known, not the path. */
  files(files: File[]): void;
  /** From the editor's own file list. */
  uris(uris: string[]): void;
}

const URI_LIST = 'application/vnd.code.uri-list';
const URLS = 'resourceurls';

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

/** A picture from the desktop. The editor's script in this page hears about a drag only after us, on `window`.
    So stopping the event at `document` keeps the drag here, without Shift. */
export function isPicture(data: Pick<DataTransfer, 'items'> | null): boolean {
  const items = [...(data?.items ?? [])];
  return items.length > 0 && items.every((i) => i.kind === 'file' && i.type.startsWith('image/'));
}

export function createDrop(host: DropHost): HTMLElement {
  const label = h('span');
  const el = h('div', { id: 'drop', 'aria-hidden': 'true' }, label);
  el.hidden = true;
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

  /** Will the drop reach us? If not, the editor takes the drag any moment, and we may not even hear that it ended. */
  const over = (e: DragEvent) => {
    if (!wanted(e)) return;
    e.preventDefault(); // or the browser refuses the drop
    const picture = isPicture(e.dataTransfer);
    if (picture) e.stopPropagation();
    if (picture || e.shiftKey) show('Drop to add to your message', true);
    else if (el.hidden || el.classList.contains('on')) {
      show('Hold Shift while you drag to drop it here', false);
      timer = setTimeout(hide, 4000);
    }
  };
  document.addEventListener('dragenter', over);
  document.addEventListener('dragover', (e) => {
    over(e);
    if (wanted(e)) e.dataTransfer!.dropEffect = 'copy';
  });
  document.addEventListener('dragleave', (e) => {
    // Not when it moved between two elements of this page. The hint about Shift stays until its time is up.
    if (!e.relatedTarget && el.classList.contains('on')) hide();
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
