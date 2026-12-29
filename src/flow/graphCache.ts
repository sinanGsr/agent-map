// The last graph on disk (in the extension's own storage), so that opening the map shows something at once
// while the code is read again. Always replaced by a fresh scan; losing it only costs that head start.
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { FlowGraph } from '../shared/flow';
import type { ScanRoot } from './scan';

/** Raise when the shape of FlowGraph or the grouping changes: older files are then ignored. */
const FORMAT = 3;

/** A saved graph only counts for the same folders with the same hidden paths. */
export const graphKey = (roots: ScanRoot[], hidden: string[]) => JSON.stringify([FORMAT, roots.map((r) => [r.key, r.dir]), hidden]);

/** Two graphs with the same hash are the same: then nothing has to be sent or drawn again. */
export const hashOf = (graphJson: string) => createHash('sha1').update(graphJson).digest('hex');

export interface SavedGraph {
  graph: FlowGraph;
  /** Missing in files of earlier versions. */
  hash?: string;
}

export async function loadSaved(file: string, key: string): Promise<SavedGraph | undefined> {
  try {
    const saved = JSON.parse(await fs.readFile(file, 'utf8')) as { key?: string } & SavedGraph;
    const g = saved.graph;
    const whole = saved.key === key && Array.isArray(g?.nodes) && Array.isArray(g.edges) && Array.isArray(g.roots) && Array.isArray(g.ownerIds) && g.owners;
    return whole ? { graph: g, hash: saved.hash } : undefined;
  } catch {
    return undefined; // never saved, or cut off half-way
  }
}

export const loadGraph = async (file: string, key: string): Promise<FlowGraph | undefined> => (await loadSaved(file, key))?.graph;

export class GraphSaver {
  /** Beginning of the file on disk: it names the graph by its hash. */
  private last: string | undefined;

  /** Writes only a graph that differs from the one on disk. Returns whether it wrote. `json`: the graph, if at hand as text. */
  async save(file: string, key: string, graph: FlowGraph, json = JSON.stringify(graph)): Promise<boolean> {
    const head = `{"key":${JSON.stringify(key)},"hash":"${hashOf(json)}","graph":`;
    if (head === this.last) return false;
    const text = `${head}${json}}`;
    if (this.last === undefined && text === (await fs.readFile(file, 'utf8').catch(() => ''))) {
      this.last = head;
      return false;
    }
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      // Rename is atomic: a reader sees the old or the new file, never half of one.
      const temp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temp, text);
      await fs.rename(temp, file);
      this.last = head;
      return true;
    } catch {
      return false; // no room, no permission: the map works without it
    }
  }
}
