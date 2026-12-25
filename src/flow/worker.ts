// Worker thread around FlowScanner: reading and parsing a big repo must never block the extension host.
import { parentPort } from 'node:worker_threads';
import { graphKey, GraphSaver } from './graphCache';
import { FlowScanner, type ScanRoot } from './scan';

const scanner = new FlowScanner();
const saver = new GraphSaver();
let last: Promise<unknown> = Promise.resolve();

parentPort!.on('message', (msg: { id: number; roots: ScanRoot[]; hidden: string[]; saveTo?: string }) => {
  // One at a time: scans share the cache.
  last = last.then(async () => {
    try {
      const graph = await scanner.scan(msg.roots, msg.hidden);
      parentPort!.postMessage({ id: msg.id, graph });
      if (msg.saveTo) await saver.save(msg.saveTo, graphKey(msg.roots, msg.hidden), graph);
    } catch (err) {
      parentPort!.postMessage({ id: msg.id, error: (err as Error).message });
    }
  });
});
