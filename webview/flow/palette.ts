// The colors of the theme for a canvas, which cannot read CSS variables. The browser works them out on a
// hidden element; asked once per theme, because asking is slow.
import type { Lane } from '../../src/shared/flow';
import type { FileState } from '../../src/shared/messages';

const mix = (a: string, percent: number, b: string) => `color-mix(in srgb, ${a} ${percent}%, ${b})`;
const each = <K extends string, V>(keys: readonly K[], make: (k: K) => V) => Object.fromEntries(keys.map((k) => [k, make(k)])) as Record<K, V>;

export type Palette = ReturnType<typeof readPalette>;

export function readPalette(root: HTMLElement) {
  const probe = document.createElement('i');
  probe.hidden = true;
  root.append(probe);
  const color = (css: string) => {
    probe.style.color = css;
    return getComputedStyle(probe).color;
  };
  /** Roughly what is behind the lines: the bands have a tint. */
  const tinted = mix('var(--be)', 7, 'var(--bg)');
  // The same recipes as in flow.css.
  const palette = {
    lane: each<Lane, { box: string; card: string; edge: string; lid: string }>(['db', 'be', 'fe'], (l) => ({
      box: color(mix(`var(--${l})`, 32, 'transparent')),
      card: color(l === 'db' ? mix('var(--db)', 13, 'var(--surface)') : l === 'fe' ? mix('var(--fe)', 5, 'var(--bg)') : 'var(--surface)'),
      edge: color(mix(`var(--${l})`, 60, 'transparent')),
      lid: color(mix(`var(--${l})`, 30, 'var(--surface)')),
    })),
    state: each<FileState, string>(['read', 'edited', 'created', 'deleted'], (s) => color(`var(--${s})`)),
    impact: color('var(--impact)'),
    source: color('var(--ai)'),
    boxFill: color(mix('var(--bg)', 72, 'transparent')),
    text: color('var(--fg)'),
    dim: color('var(--dim)'),
    /** Words that are too small to read. */
    ink: color(mix('var(--fg)', 45, 'var(--bg)')),
    button: color(mix('var(--fe)', 78, '#123')),
    screen: color('var(--screen)'),
    frame: color(mix('var(--fg)', 26, 'var(--bg)')),
    /** Lines at rest, behind a lit path, and lit. Mixed with the background instead of transparent: bundles lie on each other. */
    line: each(['data', 'call', 'nav', 'ai'] as const, (k) => {
      const c = `var(--${{ data: 'db', call: 'be', nav: 'fe', ai: 'ai' }[k]})`;
      return { main: color(mix(c, 75, 'var(--bg)')), detail: color(mix(c, 60, 'var(--bg)')), dimmed: color(mix(c, 9, tinted)), lit: color(c) };
    }),
    font: getComputedStyle(root).fontFamily,
  };
  probe.remove();
  return palette;
}
