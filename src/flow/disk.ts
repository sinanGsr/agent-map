// Reading files for the scan. Asynchronous reads go through a pool of 4 threads that the whole extension host shares:
// a scan that fills it makes every other extension wait. They also cost 3 to 5 times the CPU. The scan has a thread of
// its own, so it can simply wait for the disk. Only where each answer takes long (a network drive) are several asked at once.
import * as fs from 'node:fs';

/** Leaves one thread of the shared pool to the others. */
export const AT_ONCE = 3;
const SLOW_MS = 0.4;
/** The speed is judged by this many answers at a time. */
const SAMPLE = 100;

export class Disk {
  private slow = false;
  private count = 0;
  private spent = 0;

  /** `now`: for tests. */
  constructor(private readonly now: () => number = () => performance.now()) {}

  list(dir: string): fs.Dirent[] | Promise<fs.Dirent[]> {
    return this.ask(() => fs.readdirSync(dir, { withFileTypes: true }), () => fs.promises.readdir(dir, { withFileTypes: true }));
  }

  stat(file: string): fs.Stats | Promise<fs.Stats> {
    return this.ask(() => fs.statSync(file), () => fs.promises.stat(file));
  }

  read(file: string): string | Promise<string> {
    return this.ask(() => fs.readFileSync(file, 'utf8'), () => fs.promises.readFile(file, 'utf8'));
  }

  get isSlow(): boolean {
    return this.slow;
  }

  private ask<T>(wait: () => T, later: () => Promise<T>): T | Promise<T> {
    if (this.slow) return later();
    const start = this.now();
    try {
      return wait();
    } finally {
      this.spent += this.now() - start;
      if (++this.count === SAMPLE) {
        this.slow = this.spent / SAMPLE > SLOW_MS;
        this.count = this.spent = 0;
      }
    }
  }
}
