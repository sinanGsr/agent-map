// Worker thread around the scan: reading and parsing a big repo must never block the extension host.
import { parentPort } from 'node:worker_threads';
import { ScanJobs, type ScanRequest } from './jobs';

const jobs = new ScanJobs();
parentPort!.on('message', async (msg: ScanRequest) => parentPort!.postMessage(await jobs.run(msg)));
