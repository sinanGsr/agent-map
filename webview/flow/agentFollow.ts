// The map follows the agent, gently: only as far as needed, and never against the user's hand.
import type { Rect } from './layout';

export interface Camera {
  x: number;
  y: number;
  z: number;
}

/** After the user moved the map, leave it alone for this long. */
const HANDS_OFF = 5000;
/** Room around the target: the name tag hangs below the pointer, the popups stand above it. */
const ROOM = { side: 70, top: 96, bottom: 84 };

/** Camera that shows `rect` at `zoom` or larger, or null when it is fine as it is. Pure. */
export function cameraFor(cam: Camera, view: { w: number; h: number }, rect: Rect, zoom: number): Camera | null {
  const z = Math.max(cam.z, zoom);
  const side = Math.min(ROOM.side, view.w / 5);
  const top = Math.min(ROOM.top, view.h / 4);
  const bottom = Math.min(ROOM.bottom, view.h / 4);
  const closer = z > cam.z * 1.02;
  const along = (pos: number, from: number, size: number, low: number, high: number) => {
    const start = from * z + pos;
    const end = start + size * z;
    // Zooming in anyway: then put it in the middle. Larger than the room: show where it begins.
    if (size * z > high - low) return start > low || end < high || closer ? low - from * z : pos;
    if (closer) return (low + high - size * z) / 2 - from * z;
    return start < low ? pos + low - start : end > high ? pos + high - end : pos;
  };
  const next = { z: closer ? z : cam.z, x: along(cam.x, rect.x, rect.w, side, view.w - side), y: along(cam.y, rect.y, rect.h, top, view.h - bottom) };
  return closer || Math.hypot(next.x - cam.x, next.y - cam.y) > 2 ? next : null;
}

export const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export class Follower {
  private flight?: { from: Camera; to: Camera; start?: number; ms: number };
  private heldUntil = 0;

  hold(now: number): void {
    this.heldUntil = now + HANDS_OFF;
    this.flight = undefined;
  }
  get flying(): boolean {
    return !!this.flight;
  }
  held(now: number): boolean {
    return now < this.heldUntil;
  }
  fly(from: Camera, to: Camera, ms: number): void {
    this.flight = { from, to, ms };
  }
  stop(): void {
    this.flight = undefined;
  }
  /** Camera of this frame. */
  step(now: number): Camera | null {
    const f = this.flight;
    if (!f) return null;
    f.start ??= now;
    const t = f.ms ? Math.min(1, (now - f.start) / f.ms) : 1;
    if (t >= 1) this.flight = undefined;
    const k = ease(t);
    const mix = (a: number, b: number) => a + (b - a) * k;
    return { x: mix(f.from.x, f.to.x), y: mix(f.from.y, f.to.y), z: mix(f.from.z, f.to.z) };
  }
}
