// Drawing a map with hundreds or thousands of cards. The cost must depend on the window, not on the project:
//  - near: cards and boxes in view are real elements (shelf.ts); the lines behind them are a picture
//  - far: everything is a picture (picture.ts), except the few cards that matter now (host.pinned) and the
//    one under the pointer. So hover, click, double-click and tooltips are those of a real card.
// Work is done in small pieces, one per frame, and only while there is some: at rest this costs nothing.
import type { Box, Card, Curve, Rect, Scene } from './layout';
import { readPalette, type Palette } from './palette';
import { Picture, type Look } from './picture';
import { Shelf } from './shelf';
import { covers, crosses, Grid, grow, overlaps, readable, seenBy, strand, type Strand } from './visible';

export interface BigHost {
  view: HTMLElement;
  /** Things in the page, by id. */
  cardEls: Map<string, HTMLElement>;
  boxEls: Map<string, HTMLElement>;
  buildCard(c: Card): HTMLElement;
  buildBox(b: Box): HTMLElement;
  /** What follows the cards and the boxes in the page. */
  afterCards(): Node;
  afterBoxes(): Node;
  camera(): { x: number; y: number; z: number };
  look(id: string): Look;
  /** A path is lit and the rest steps back. */
  dimmed(): boolean;
  /** Is this line on the lit path? */
  isLit(c: Curve): boolean;
  /** Draw these lit lines as elements, because they move. */
  drawLit(curves: Curve[]): void;
  /** Cards that are real at any zoom. */
  pinned(): string[];
  /** Zoomed out: whole boxes are connected instead of cards. */
  simple(): boolean;
  titles(): number;
  /** Slow to compute, so asked only when needed. */
  curves(): Curve[];
  mainCurves(): Curve[];
}

/** Time per frame. A frame has 16 ms, and the browser needs most of it to lay out and paint what we made. */
const PAINT_MS = 6;
const BUILD_MS = 3;
/** The first picture may take longer: until then the map is empty. */
const FIRST_MS = 30;
/** Around the window: painted, built, and how far away an element may be before it goes. */
const MARGIN = { paint: 0.3, build: 0.1, keep: 0.5 };
/** Elements asked for one by one (the agent measures a button) stay for a while. */
const RECENT = 8;
/** More lit lines than this are not worth an element with moving dashes each. */
const MAX_LIT = 150;

export function createBigMap(host: BigHost) {
  const picture = new Picture();
  const cards = new Shelf<Card>(host.cardEls, host.buildCard, host.afterCards);
  const boxes = new Shelf<Box>(host.boxEls, host.buildBox, host.afterBoxes);
  let on = false;
  let byId = new Map<string, Card>();
  let boxById = new Map<string, Box>();
  let cardGrid = new Grid<Card>([]);
  let boxGrid = new Grid<Box>([]);
  let mains: Strand[] = [];
  let details: Strand[] | null = null;
  /** On the way to `details`. */
  let raw: Curve[] | null = null;
  let parsed: Strand[] = [];
  let palette: Palette | undefined;
  let size = { w: host.view.clientWidth, h: host.view.clientHeight };
  let near = false;
  let moving = false;
  let zooming = false;
  let lastZoom = 0;
  /** What is lit or colored changed since the picture was started. */
  let stale = false;
  let litNow: Strand[] = [];
  let recent: string[] = [];
  let underPointer: Card | Box | undefined;
  let frame = 0;
  let linesTimer: number | undefined;

  new ResizeObserver(() => {
    size = { w: host.view.clientWidth, h: host.view.clientHeight };
    if (on) sync(false);
  }).observe(host.view);
  const themed = new MutationObserver(() => {
    palette = undefined;
    changed();
  });
  themed.observe(document.documentElement, { attributeFilter: ['style', 'class'] });
  themed.observe(document.body, { attributeFilter: ['class'] });

  // ---------- another drawing ----------

  /**
   * The host has put bands, names and `layer` in the page, and removed outdated cards and boxes.
   */
  function open(scene: Scene): void {
    on = true;
    byId = new Map(scene.cards.map((c) => [c.id, c]));
    boxById = new Map(scene.boxes.map((b) => [b.id, b]));
    cardGrid = new Grid(scene.cards);
    boxGrid = new Grid(scene.boxes);
    boxes.open(scene.boxes);
    cards.open(scene.cards);
    mains = host.mainCurves().map(strand);
    details = raw = null;
    parsed = [];
    underPointer = undefined;
    recent = [];
    changed();
    linesSoon();
  }

  /** `same`: the same map comes back after an edit. Then the old picture stays until the new one is ready. */
  function close(same: boolean): void {
    if (!on) return;
    on = false;
    clearTimeout(linesTimer);
    cancelAnimationFrame(frame);
    frame = 0;
    picture.drop();
    if (!same) {
      host.view.classList.remove('far');
      picture.clear();
    }
    byId.clear();
    details = raw = null;
    mains = litNow = parsed = [];
  }

  /** Colors or the lit path changed. */
  function changed(): void {
    if (!on) return;
    stale = true;
    // The cards light up at once; the lines join them as soon as they are known.
    litNow = host.dimmed() && details ? details.filter((s) => host.isLit(s.curve)) : [];
    if (host.dimmed() && !details) linesSoon(60);
    if (picture.shown) drawLit(picture.shown.area);
    sync(moving);
  }

  /** The way of every single line takes a while to compute. Never while the map moves: that would be a hitch. */
  function linesSoon(wait = 400): void {
    clearTimeout(linesTimer);
    linesTimer = window.setTimeout(() => {
      if (moving) return linesSoon();
      raw ??= host.curves();
      // Then to numbers, in small bites.
      const until = performance.now() + 8;
      while (parsed.length < raw.length && performance.now() < until) parsed.push(strand(raw[parsed.length]));
      if (parsed.length < raw.length) return linesSoon(0);
      details = parsed;
      raw = null;
      changed();
    }, wait);
  }

  function drawLit(area: Rect): void {
    const seen = litNow.filter((s) => crosses(s, area));
    host.drawLit(seen.length > MAX_LIT ? [] : seen.map((s) => s.curve));
  }

  // ---------- the camera ----------

  /** Called in every frame that moves the map, and once when it comes to rest. */
  function sync(isMoving: boolean): void {
    if (!on) return;
    const { z } = host.camera();
    moving = isMoving;
    zooming = moving && z !== lastZoom;
    lastZoom = z;
    near = readable(z, near);
    plan();
  }

  const plan = () => void (frame ||= requestAnimationFrame(work));
  const window_ = () => seenBy(host.camera(), size);

  /** Does the picture on the screen no longer do? */
  function outdated(): boolean {
    const p = picture.shown;
    if (!p || stale) return true;
    const ratio = host.camera().z / p.zoom;
    if (!covers(p.area, grow(window_(), moving ? 0.05 : 0))) return true;
    if (!moving) return Math.abs(ratio - 1) > 0.01 || p.near !== near || p.level !== level() || p.titles !== host.titles();
    return ratio > 1.8 || ratio < 0.6 || (!zooming && p.near !== near);
  }

  /** On the way in, the main lines stay until all of them are ready. */
  const level = () => (host.simple() || !details ? 'main' : 'detail');

  function work(): void {
    frame = 0;
    if (!on) return;
    const start = performance.now();
    if (!picture.busy && outdated()) {
      const area = grow(window_(), MARGIN.paint);
      stale = false;
      palette ??= readPalette(host.view);
      const lit = litNow.length > MAX_LIT && litNow.filter((s) => crosses(s, area)).length > MAX_LIT ? litNow : [];
      picture.start({
        area, zoom: host.camera().z, near, dimmed: host.dimmed(), titles: host.titles(), level: level(), lit,
        strands: level() === 'main' ? mains : details ?? [], cards: cardGrid, boxes: boxGrid, look: host.look, palette,
      });
    }
    if (picture.busy && picture.work(start + (picture.shown ? PAINT_MS : FIRST_MS))) {
      const shot = picture.shown!;
      host.view.classList.toggle('far', !shot.near);
      drawLit(shot.area);
    }
    // While zooming, only the picture grows: which cards are needed is known when it stops.
    const more = !zooming && place(performance.now() + BUILD_MS);
    if (more || picture.busy || outdated()) plan();
  }

  /** Bring in what is in view, take out what is far away. True: not finished. */
  function place(until: number): boolean {
    const area = window_();
    const pins = new Set([...host.pinned(), ...recent]);
    if (underPointer) pins.add(underPointer.id);
    const wanted = near ? cardGrid.in(grow(area, MARGIN.build)) : [];
    const frames = near ? boxGrid.in(grow(area, MARGIN.build)) : [];
    if (underPointer && 'members' in underPointer) frames.push(underPointer as Box);
    // The blocks of the picture must be there before the cards go.
    if (near || (picture.shown && !picture.shown.near)) {
      const around = grow(area, MARGIN.keep);
      const stays = (r?: Rect) => near && !!r && overlaps(r, around);
      cards.keep((id) => pins.has(id) || stays(byId.get(id)));
      boxes.keep((id) => id === underPointer?.id || stays(boxById.get(id)));
    }
    boxes.want(frames);
    // First the ones that matter.
    cards.want([...new Set([...[...pins].map((id) => byId.get(id)).filter((c): c is Card => !!c), ...wanted])]);
    return boxes.work(until) || cards.work(until);
  }

  // ---------- single cards ----------

  /** The element of a card, wherever it is on the map. */
  function element(id: string): HTMLElement | undefined {
    const c = on ? byId.get(id) : undefined;
    if (!c) return host.cardEls.get(id);
    recent = [id, ...recent.filter((r) => r !== id)].slice(0, RECENT);
    return cards.add(c);
  }

  /** Something painted is under the pointer: make it real, and the browser does the rest. */
  function point(x: number, y: number): HTMLElement | undefined {
    if (!on || moving) return undefined;
    const cam = host.camera();
    const [mx, my] = [(x - cam.x) / cam.z, (y - cam.y) / cam.z];
    const card = cardGrid.at(mx, my);
    const box = card ? undefined : boxGrid.at(mx, my);
    const hit = card ?? (box && my < box.y + 30 ? box : undefined);
    const known = hit === underPointer;
    underPointer = hit;
    if (!known) plan(); // the one before may go
    if (card) return cards.add(card);
    return hit && boxes.add(hit as Box).querySelector<HTMLElement>('button')!;
  }

  return { layer: picture.el, open, close, changed, sync, element, point, get on() { return on; } };
}
