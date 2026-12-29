// A painted picture of a part of a big map: its lines, and from far away also its boxes and cards.
// It is a bit larger than the window and lies in the map, so while the camera moves the browser only slides
// it. A new one is painted a few milliseconds per frame on a second canvas, and shown when it is complete.
import type { FlowNode } from '../../src/shared/flow';
import type { FileState } from '../../src/shared/messages';
import { h } from './dom';
import type { Box, Card, Rect } from './layout';
import type { Palette } from './palette';
import { crosses, heads, lineStyle, trace, type Grid, type Level, type Strand } from './visible';

/** What a card shows besides its content. */
export interface Look {
  state?: FileState;
  impact?: 'source' | 'hit';
  /** On the lit path. */
  lit: boolean;
}

export interface Shot {
  /** Part of the map in the picture. */
  area: Rect;
  zoom: number;
  /** Cards are real elements: then only a pale place holder is painted, for those still on their way. */
  near: boolean;
  /** Something is lit, so everything else steps back. */
  dimmed: boolean;
  /** Size of the box titles, as in the page. */
  titles: number;
  level: Level;
  strands: Strand[];
  /** Lit lines, when there are too many of them to be elements. */
  lit: Strand[];
  cards: Grid<Card>;
  boxes: Grid<Box>;
  look(id: string): Look;
  palette: Palette;
}

/** 32 MB per canvas. On a large sharp screen the picture gets a little softer instead of eating the memory. */
const MAX_PIXELS = 8_000_000;
/** Work between two looks at the clock. */
const CHUNK = 25;

export class Picture {
  private canvases = [0, 1].map(() => h('canvas', { class: 'picture', hidden: true }));
  /** Holds both, so there is one fixed place for them in the page. */
  el = h('div', {}, ...this.canvases);
  private job?: { steps: Generator; shot: Shot };
  /** The picture on the screen. */
  shown?: Shot;

  get busy(): boolean {
    return !!this.job;
  }

  start(shot: Shot): void {
    const canvas = this.canvases[1];
    const px = shot.zoom * Math.min(devicePixelRatio, Math.sqrt(MAX_PIXELS / (shot.area.w * shot.area.h)) / shot.zoom);
    const [w, hgt] = [Math.round(shot.area.w * px), Math.round(shot.area.h * px)];
    const pen = canvas.getContext('2d')!;
    // Setting the size also asks for new memory, so only when it is another size.
    if (canvas.width !== w || canvas.height !== hgt) Object.assign(canvas, { width: w, height: hgt });
    else {
      pen.resetTransform();
      pen.clearRect(0, 0, w, hgt);
    }
    pen.setTransform(px, 0, 0, px, -shot.area.x * px, -shot.area.y * px);
    this.job = { steps: paint(pen, shot), shot };
  }

  /** Paint until the time is up. True: a new picture is on the screen. */
  work(until: number): boolean {
    if (!this.job) return false;
    do if (this.job.steps.next().done) return this.show(this.job.shot);
    while (performance.now() < until);
    return false;
  }

  private show(shot: Shot): true {
    const [old, next] = this.canvases;
    const { area } = shot;
    Object.assign(next.style, { left: `${area.x}px`, top: `${area.y}px`, width: `${area.w}px`, height: `${area.h}px` });
    next.hidden = false;
    old.hidden = true;
    this.canvases = [next, old];
    this.job = undefined;
    this.shown = shot;
    return true;
  }

  /** The map changed: a half painted picture of the old one is worth nothing. */
  drop(): void {
    this.job = undefined;
  }

  /** Another map. Also gives the memory back. */
  clear(): void {
    this.drop();
    this.shown = undefined;
    for (const c of this.canvases) Object.assign(c, { width: 0, height: 0, hidden: true });
  }
}

type Pen = CanvasRenderingContext2D;

function* paint(pen: Pen, shot: Shot): Generator {
  if (!shot.near) yield* paintBoxes(pen, shot);
  yield* paintLines(pen, shot, shot.strands, shot.level, shot.dimmed ? 'dimmed' : shot.level);
  yield* paintLines(pen, shot, shot.lit, 'detail', 'lit');
  let n = 0;
  for (const c of shot.cards.in(shot.area)) {
    if (shot.near) placeholder(pen, c, shot);
    else block(pen, c, shot);
    if (++n % CHUNK === 0) yield;
  }
}

function* paintBoxes(pen: Pen, { boxes, area, palette, titles, zoom }: Shot): Generator {
  let n = 0;
  pen.textBaseline = 'middle';
  for (const b of boxes.in(area)) {
    pen.beginPath();
    pen.roundRect(b.x, b.y, b.w, b.h, 11);
    pen.fillStyle = palette.boxFill;
    pen.fill();
    pen.strokeStyle = palette.lane[b.lane].box;
    // Never thinner than a pixel can show.
    pen.lineWidth = Math.max(1, 0.6 / zoom);
    pen.stroke();
    const size = 12.5 * titles;
    pen.font = `600 ${size}px ${palette.font}`;
    pen.fillStyle = palette.text;
    const count = String(b.members.length);
    const title = cut(pen, b.title, b.w - 28 - 7 - count.length * 8);
    pen.fillText(title, b.x + 15, b.y + 17);
    const after = b.x + 15 + pen.measureText(title).width + 7;
    pen.font = `11px ${palette.font}`;
    pen.fillStyle = palette.dim;
    pen.fillText(count, after, b.y + 18);
    if (++n % CHUNK === 0) yield;
  }
}

/** The text, shortened until it fits. */
function cut(pen: Pen, text: string, room: number): string {
  const w = pen.measureText(text).width;
  if (w <= room) return text;
  let n = Math.floor((text.length * room) / w);
  while (n > 0 && pen.measureText(`${text.slice(0, n)}…`).width > room) n--;
  return `${text.slice(0, n)}…`;
}

const ARROW = { main: 1.4, detail: 0.9 };
const DASH = { nav: [2, 4], ai: [7, 5], none: [] };

function* paintLines(pen: Pen, { area, palette, zoom }: Shot, strands: Strand[], level: Level, tone: 'main' | 'detail' | 'dimmed' | 'lit'): Generator {
  // Changing the pen costs more than drawing, so: everything of one kind and width together.
  const kinds = new Map<string, Strand[]>();
  for (const s of strands) {
    if (!crosses(s, area)) continue;
    const { kind, ai, width } = lineStyle(s.curve, level);
    const key = `${ai ? 'ai' : kind} ${width}`;
    const list = kinds.get(key);
    if (list) list.push(s);
    else kinds.set(key, [s]);
  }
  yield;
  for (const [key, list] of kinds) {
    const [kind, width] = key.split(' ') as ['nav' | 'data' | 'call' | 'ai', string];
    const color = palette.line[kind][tone];
    for (let i = 0; i < list.length; i += CHUNK) {
      const some = list.slice(i, i + CHUNK);
      pen.beginPath();
      for (const s of some) trace(pen, s, area);
      pen.strokeStyle = color;
      pen.lineWidth = Math.max(Number(width), 0.7 / zoom);
      pen.lineJoin = 'round';
      // From far away dashes are too small to see, but still slow to draw.
      pen.setLineDash(zoom < 0.4 ? DASH.none : kind === 'nav' || kind === 'ai' ? DASH[kind] : DASH.none);
      pen.stroke();
      pen.setLineDash(DASH.none);
      pen.beginPath();
      for (const s of some) for (const a of heads(s)) arrowhead(pen, a, ARROW[level]);
      pen.fillStyle = color;
      pen.fill();
      yield;
    }
  }
}

/** The same triangle as the SVG marker in main.ts: from 1,1 over 9,5 to 1,9, with 8.5,5 on the end of the line. */
function arrowhead(pen: Pen, a: { x: number; y: number; angle: number }, scale: number): void {
  const [cos, sin] = [Math.cos(a.angle) * scale, Math.sin(a.angle) * scale];
  const p = (x: number, y: number) => [a.x + (x - 8.5) * cos - (y - 5) * sin, a.y + (x - 8.5) * sin + (y - 5) * cos] as const;
  pen.moveTo(...p(1, 1));
  pen.lineTo(...p(9, 5));
  pen.lineTo(...p(1, 9));
  pen.closePath();
}

// ---------- cards ----------

function shape(pen: Pen, c: Card): void {
  pen.beginPath();
  if (c.lane === 'db') pen.roundRect(c.x, c.y, c.w, c.h, { x: c.w / 2, y: 11 });
  else pen.roundRect(c.x, c.y, c.w, c.h, c.lane === 'be' ? 7 : 10);
}

function placeholder(pen: Pen, c: Card, { dimmed, look, palette }: Shot): void {
  pen.globalAlpha = dimmed && !look(c.id).lit ? 0.1 : 0.7;
  shape(pen, c);
  pen.fillStyle = palette.lane[c.lane].card;
  pen.fill();
  pen.globalAlpha = 1;
}

/** A card from far away: its shape, its colors, and bars instead of words nobody could read. */
function block(pen: Pen, c: Card, { dimmed, look, palette, zoom }: Shot): void {
  const l = look(c.id);
  const lane = palette.lane[c.lane];
  const n = c.node!;
  const mark = l.impact === 'source' ? palette.source : l.impact ? palette.impact : l.state && palette.state[l.state];
  pen.globalAlpha = dimmed && !l.lit ? 0.22 : 1;
  shape(pen, c);
  pen.fillStyle = lane.card;
  pen.fill();
  // A color says what happened, so it must be seen from any distance (.far in flow.css does the same).
  pen.lineWidth = mark ? Math.max(2, 1.6 / zoom) : Math.max(1.3, 0.35 / zoom);
  pen.strokeStyle = mark ?? lane.edge;
  if (c.lane === 'fe') screenBlock(pen, c, n, palette, mark);
  else pen.stroke();
  if (c.lane === 'db') {
    pen.beginPath();
    pen.ellipse(c.x + c.w / 2, c.y + 11, c.w / 2, 11, 0, 0, 7);
    pen.fillStyle = lane.lid;
    pen.fill();
    pen.stroke();
    bar(pen, c.x + c.w / 2 - words(n.label, 100) / 2, c.y + 28, words(n.label, 100), 6, palette.ink);
    n.columns?.slice(0, 5).forEach((col, i) => c.y + 52 + i * 15 < c.y + c.h && bar(pen, c.x + 12, c.y + 48 + i * 15, words(col.name, 90), 3, palette.frame));
  } else if (c.lane === 'be') {
    bar(pen, c.x + 6, c.y + 7, 38, 16, n.method === 'GET' || n.method === 'ANY' ? palette.lane.fe.box : lane.box);
    bar(pen, c.x + 54, c.y + 12, words(n.label, 185), 6, palette.ink);
  }
  if (mark) {
    // Where the badge of the real card is.
    pen.beginPath();
    pen.roundRect(c.x + c.w - 60, c.lane === 'fe' ? c.y + c.h - 10 : c.y - 9, 52, 18, 9);
    pen.fillStyle = mark;
    pen.fill();
  }
  pen.globalAlpha = 1;
}

const HEIGHT: Record<NonNullable<FlowNode['wire']>[number]['kind'], number> = { title: 7, text: 4, input: 16, button: 16, image: 30, list: 40, map: 50, tabs: 6, toggle: 8, chart: 36 };

function screenBlock(pen: Pen, c: Card, n: FlowNode, palette: Palette, mark?: string): void {
  bar(pen, c.x, c.y + 5, words(n.label, c.w), 6, palette.ink);
  const phone = n.device === 'phone';
  const top = c.y + 34;
  pen.beginPath();
  pen.roundRect(c.x + 1, top, c.w - 2, c.h - 35, phone ? 17 : 7);
  pen.fillStyle = palette.screen;
  pen.fill();
  pen.strokeStyle = mark ?? palette.frame;
  pen.stroke();
  const [left, w] = phone ? [c.x + 12, c.w - 24] : [c.x + 24, c.w - 48];
  let y = top + (phone ? 18 : 24);
  for (const item of n.wire ?? []) {
    const tall = HEIGHT[item.kind];
    if (y + tall > c.y + c.h - 8) break;
    const action = item.kind === 'button';
    bar(pen, left, y, action && !phone ? 60 : item.kind === 'title' ? w * 0.6 : w, tall, action ? palette.button : item.kind === 'title' ? palette.ink : palette.frame);
    y += tall + 6;
  }
}

const words = (text: string, most: number) => Math.min(most, text.length * 6.5);
function bar(pen: Pen, x: number, y: number, w: number, tall: number, color: string): void {
  pen.fillStyle = color;
  pen.fillRect(x, y, w, tall);
}
