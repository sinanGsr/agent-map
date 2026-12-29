/** Shorter than a frame: typing stays smooth in between. */
const SLICE_MS = 8;

/**
 * Runs a loop in short pieces and lets everything else go first in between. For long lists in the extension host, which
 * all extensions share. `stop` ends it early.
 */
export async function inSlices<T>(items: readonly T[], run: (item: T) => void, stop: () => boolean = () => false): Promise<void> {
  let start = performance.now();
  for (const item of items) {
    if (performance.now() - start > SLICE_MS) {
      await new Promise((r) => setImmediate(r));
      if (stop()) return;
      start = performance.now();
    }
    run(item);
  }
}
