// The 2D "floor plan": the whole workspace drawn on one canvas.
// Files the agent touched are colored, and the most recent ones "lift" off the floor as
// labeled cards with a shadow (a cheap 2D preview of the Stage 3 blocks).
import type { FileActivity, FileState, TreeNode } from '../src/shared/messages';
import { HEADER, layoutTree, type Placed, type Rect } from './treemap';

/** Touched files are drawn at least this big, on top of their neighbours, so they never vanish. */
const MIN_MARK = 6;
/** Card budget: every change gets a card, reads only the most recent few. Keeps the floor readable. */
const MAX_CHANGE_CARDS = 24;
const MAX_READ_CARDS = 6;

interface Palette {
  fg: string;
  muted: string;
  card: string;
  border: string;
  accent: string;
  tile: string;
  state: Record<FileState, string>;
}

interface Card {
  path: string;
  rect: Rect; // where the card is drawn
  anchor: { x: number; y: number }; // center of the file's tile on the floor
  rank: number; // 0 = most recent
  text: string;
  sub: string;
  act: FileActivity;
}

export class Floor2D {
  private placed: Placed[] = [];
  private byPath = new Map<string, Placed>();
  private root: TreeNode | null = null;
  private activePath: string | null = null;
  private hoverPath: string | null = null;
  private activity: Record<string, FileActivity> = {};
  private latest: string | null = null;
  private cards: Card[] = [];
  private readonly ctx: CanvasRenderingContext2D;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  setTree(root: TreeNode): void {
    this.root = root;
    this.relayout();
  }

  setActivity(activity: Record<string, FileActivity>, latest: string | null): void {
    this.activity = activity;
    this.latest = latest;
    this.draw();
  }

  setActive(path: string | null): void {
    this.activePath = path;
    this.draw();
  }

  setHover(path: string | null): void {
    if (path === this.hoverPath) return;
    this.hoverPath = path;
    this.draw();
  }

  /** Recompute layout for the current canvas size (call on resize). */
  relayout(): void {
    const dpr = window.devicePixelRatio || 1;
    const { clientWidth: w, clientHeight: h } = this.canvas;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.placed = this.root ? layoutTree(this.root, { x: 0, y: 0, w, h }) : [];
    this.byPath = new Map(this.placed.map((p) => [p.node.path, p]));
    this.draw();
  }

  /** Cards first (they sit on top), then the deepest floor item under the point. */
  hitTest(x: number, y: number): { path: string; isFolder: boolean } | null {
    for (let i = this.cards.length - 1; i >= 0; i--) {
      if (inside(this.cards[i].rect, x, y)) return { path: this.cards[i].path, isFolder: false };
    }
    for (let i = this.placed.length - 1; i >= 0; i--) {
      if (inside(this.placed[i].rect, x, y)) return { path: this.placed[i].node.path, isFolder: this.placed[i].isFolder };
    }
    return null;
  }

  activityOf(path: string): FileActivity | undefined {
    return this.activity[path];
  }

  private palette(): Palette {
    const css = getComputedStyle(document.body);
    const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    return {
      fg: v('--vscode-foreground', '#ccc'),
      muted: v('--vscode-descriptionForeground', '#999'),
      card: v('--vscode-editorWidget-background', '#252526'),
      border: v('--vscode-panel-border', '#444'),
      accent: v('--vscode-focusBorder', '#3794ff'),
      tile: v('--am-tile', 'rgba(150,150,160,0.22)'),
      state: {
        read: v('--am-read', '#5aa9ff'),
        edited: v('--am-edited', '#ff9f43'),
        created: v('--am-created', '#3ddc97'),
        deleted: v('--am-deleted', '#ff5c6c'),
      },
    };
  }

  private draw(): void {
    const ctx = this.ctx;
    const pal = this.palette();
    const css = getComputedStyle(document.body);
    const font = css.getPropertyValue('--vscode-font-family') || 'sans-serif';
    // With activity on the floor, the untouched rest steps back so the changes stand out.
    const busy = Object.keys(this.activity).length > 0;

    ctx.clearRect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
    ctx.font = `11px ${font}`;
    ctx.textBaseline = 'middle';

    for (const p of this.placed) {
      const { x, y, w, h } = p.rect;
      if (p.isFolder) {
        ctx.fillStyle = `rgba(128,128,128,${Math.min(0.04 + p.depth * 0.025, 0.14)})`;
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = pal.border;
        ctx.globalAlpha = busy ? 0.6 : 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        if (h > HEADER * 2 && w > 40) {
          ctx.fillStyle = pal.fg;
          ctx.globalAlpha = busy ? 0.5 : 0.75;
          ctx.fillText(fit(ctx, p.node.name, w - 8), x + 4, y + HEADER / 2 + 1);
        }
        ctx.globalAlpha = 1;
        continue;
      }

      const act = this.activity[p.node.path];
      const isHover = p.node.path === this.hoverPath;
      if (act?.state === 'deleted') {
        // Ghost: the file is gone, so only a dashed outline remains where it used to be.
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = pal.state.deleted;
        ctx.fillRect(x + 0.5, y + 0.5, w - 1, h - 1);
        ctx.globalAlpha = 1;
        ctx.setLineDash([3, 2]);
        ctx.strokeStyle = pal.state.deleted;
        ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
        ctx.setLineDash([]);
      } else if (act) {
        ctx.fillStyle = pal.state[act.state];
        ctx.fillRect(x + 0.5, y + 0.5, w - 1, h - 1);
      } else {
        ctx.fillStyle = pal.tile;
        ctx.globalAlpha = isHover ? 1 : busy ? 0.5 : 0.8;
        ctx.fillRect(x + 0.5, y + 0.5, w - 1, h - 1);
        ctx.globalAlpha = 1;
      }
      if (p.node.path === this.activePath) {
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
        ctx.lineWidth = 1;
      }
      if (w > 50 && h > 14) {
        ctx.fillStyle = act && act.state !== 'deleted' ? '#111' : pal.fg;
        ctx.globalAlpha = act ? 0.9 : busy ? 0.35 : 0.6;
        ctx.fillText(fit(ctx, p.node.name, w - 6), x + 3, y + Math.min(h / 2, 9));
        ctx.globalAlpha = 1;
      }
    }

    this.cards = this.placeCards(font);
    this.drawMarks(pal);
    this.drawCards(pal, font);
  }

  /**
   * In a big repo a touched file can be a 2 px tile, or not laid out at all (too small).
   * Draw a small square for those without a card, on the file or else its nearest visible folder.
   */
  private drawMarks(pal: Palette): void {
    const ctx = this.ctx;
    const carded = new Set(this.cards.map((c) => c.path));
    for (const [path, act] of Object.entries(this.activity)) {
      if (carded.has(path)) continue;
      const own = this.byPath.get(path);
      if (own && own.rect.w >= MIN_MARK && own.rect.h >= MIN_MARK) continue;
      const target = own ?? this.nearestPlacedAncestor(path);
      if (!target) continue;
      const c = this.anchorOf(path, target);
      ctx.fillStyle = pal.state[act.state];
      ctx.fillRect(c.x - MIN_MARK / 2, c.y - MIN_MARK / 2, MIN_MARK, MIN_MARK);
    }
  }

  /** Decide which files get a card and where, most recent first so they win the best spots. */
  private placeCards(font: string): Card[] {
    const ctx = this.ctx;
    const entries = Object.entries(this.activity).sort((a, b) => b[1].step - a[1].step);
    const changes = entries.filter(([, a]) => a.state !== 'read').slice(0, MAX_CHANGE_CARDS);
    const reads = entries.filter(([, a]) => a.state === 'read').slice(0, MAX_READ_CARDS);
    const chosen = [...changes, ...reads].sort((a, b) => b[1].step - a[1].step);

    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    const cards: Card[] = [];
    chosen.forEach(([path, act], rank) => {
      const target = this.byPath.get(path) ?? this.nearestPlacedAncestor(path);
      if (!target) return;
      const anchor = this.anchorOf(path, target);
      const scale = rank === 0 ? 1.3 : rank < 3 ? 1.12 : 1;
      const h = Math.round(20 * scale);
      ctx.font = `${rank === 0 ? 'bold ' : ''}${Math.round(11 * scale)}px ${font}`;
      const text = basename(path);
      const sub = act.state === 'deleted' ? 'deleted' : act.lines > 0 ? `+${act.lines}` : act.state === 'read' ? 'read' : '';
      const w = Math.min(
        W - 8,
        Math.ceil(ctx.measureText(text).width + ctx.measureText(sub).width + h + 18),
      );
      // "Lift": the card floats above its tile; more recent = higher.
      const lift = rank === 0 ? 14 : rank < 3 ? 10 : 6;
      const base = { x: anchor.x - w / 2, y: anchor.y - h - lift, w, h };
      const spot = this.freeSpot(base, cards, W, H);
      if (spot) cards.push({ path, rect: spot, anchor, rank, text, sub, act });
    });
    return cards;
  }

  /** Nudge a card until it overlaps no earlier card. Gives up (no card) rather than stacking. */
  private freeSpot(r: Rect, taken: Card[], W: number, H: number): Rect | null {
    const step = r.h + 3;
    const tries = [
      [0, 0], [0, -step], [0, step * 1.5], [r.w * 0.6, 0], [-r.w * 0.6, 0],
      [0, -step * 2], [r.w * 0.6, -step], [-r.w * 0.6, -step], [0, step * 2.5],
    ];
    for (const [dx, dy] of tries) {
      const c = {
        x: clamp(r.x + dx, 4, W - r.w - 4),
        y: clamp(r.y + dy, 4, H - r.h - 4),
        w: r.w,
        h: r.h,
      };
      if (!taken.some((t) => overlaps(t.rect, c, 2))) return c;
    }
    return null;
  }

  private drawCards(pal: Palette, font: string): void {
    const ctx = this.ctx;
    // Oldest first, so the most recent card ends up on top.
    for (let i = this.cards.length - 1; i >= 0; i--) {
      const c = this.cards[i];
      const color = pal.state[c.act.state];
      const { x, y, w, h } = c.rect;
      const hover = c.path === this.hoverPath;

      // Stem from the tile up to the card, and a dot on the tile: shows where the card belongs.
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.7;
      ctx.beginPath();
      ctx.moveTo(c.anchor.x, c.anchor.y);
      ctx.lineTo(clamp(c.anchor.x, x + 4, x + w - 4), y + h);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(c.anchor.x, c.anchor.y, c.rank === 0 ? 3.5 : 2.5, 0, Math.PI * 2);
      ctx.fill();

      // The card, with a soft shadow so it reads as floating above the floor.
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = c.rank === 0 ? 14 : 8;
      ctx.shadowOffsetY = c.rank === 0 ? 5 : 3;
      ctx.fillStyle = pal.card;
      roundRect(ctx, x, y, w, h, 4);
      ctx.fill();
      ctx.restore();

      ctx.strokeStyle = color;
      ctx.lineWidth = c.rank === 0 || hover ? 2 : 1;
      roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 4);
      ctx.stroke();
      ctx.lineWidth = 1;

      // Step number badge in the state color.
      const scale = h / 20;
      ctx.fillStyle = color;
      roundRect(ctx, x + 3, y + 3, h - 6, h - 6, 3);
      ctx.fill();
      ctx.fillStyle = '#111';
      ctx.font = `bold ${Math.round(10 * scale)}px ${font}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(c.act.step), x + h / 2, y + h / 2 + 0.5);
      ctx.textAlign = 'left';

      ctx.font = `${c.rank === 0 ? 'bold ' : ''}${Math.round(11 * scale)}px ${font}`;
      ctx.fillStyle = pal.fg;
      ctx.fillText(c.text, x + h + 2, y + h / 2 + 0.5);
      if (c.sub) {
        ctx.fillStyle = c.act.state === 'deleted' ? color : pal.muted;
        ctx.textAlign = 'right';
        ctx.fillText(c.sub, x + w - 6, y + h / 2 + 0.5);
        ctx.textAlign = 'left';
      }

      if (c.path === this.latest && c.rank === 0) {
        // "Now" marker on the agent's current file. (Stage 3 makes this pulse.)
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x + w - 1, y + 1, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private anchorOf(path: string, target: Placed): { x: number; y: number } {
    const { x, y, w, h } = target.rect;
    if (target.node.path === path) return { x: x + w / 2, y: y + h / 2 };
    // Not laid out itself: point at its folder's top-right corner.
    return { x: x + w - MIN_MARK, y: y + MIN_MARK };
  }

  private nearestPlacedAncestor(path: string): Placed | undefined {
    for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
      const p = this.byPath.get(path.slice(0, i));
      if (p) return p;
    }
    return undefined;
  }
}

function inside(r: Rect, x: number, y: number): boolean {
  return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
}

function overlaps(a: Rect, b: Rect, gap: number): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function fit(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  return t + '…';
}
