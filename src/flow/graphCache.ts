// The last graph on disk (in the extension's own storage), so that opening the map shows something at once
// while the code is read again. Always replaced by a fresh scan; losing it only costs that head start.
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { FlowGraph } from '../shared/flow';
import type { ScanRoot } from './scan';

/** Raise when the shape of FlowGraph or the grouping changes: older files are then ignored. */
const FORMAT = 3;

/** A saved graph only counts for the same folders with the same hidden paths. */
export const graphKey = (roots: ScanRoot[], hidden: string[]) => JSON.stringify([FORMAT, roots.map((r) => [r.key, r.dir]), hidden]);

export async function loadGraph(file: string, key: string): Promise<FlowGraph | undefined> {
  try {
    const saved = JSON.parse(await fs.readFile(file, 'utf8')) as { key?: string; graph?: FlowGraph };
    const g = saved.graph;
    return saved.key === key && Array.isArray(g?.nodes) && Array.isArray(g.edges) && Array.isArray(g.roots) && Array.isArray(g.ownerIds) && g.owners ? g : undefined;
  } catch {
    return undefined; // never saved, or cut off half-way
  }
}

export class GraphSaver {
  private last: string | undefined;

  /** Writes only a graph that differs from the one on disk. Returns whether it wrote. */
  async save(file: string, key: string, graph: FlowGraph): Promise<boolean> {
    const text = JSON.stringify({ key, graph });
    this.last ??= await fs.readFile(file, 'utf8').catch(() => '');
    if (text === this.last) return false;
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      // Rename is atomic: a reader sees the old or the new file, never half of one.
      const temp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temp, text);
      await fs.rename(temp, file);
      this.last = text;
      return true;
    } catch {
      return false; // no room, no permission: the map works without it
    }
  }
}
