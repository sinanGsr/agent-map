// Bundles four targets:
//  - dist/extension.js : runs in the VS Code extension host (Node, CommonJS)
//  - dist/flowWorker.js: reads and analyzes the code (Node worker thread)
//  - dist/flow.js      : the flow map webview (browser, IIFE)
//  - dist/webview.js   : the 3D map webview (browser, IIFE)
import * as esbuild from 'esbuild';
import fs from 'node:fs';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');

// Release builds start from an empty dist/ so stale source maps from dev builds are not packaged.
if (production) fs.rmSync('dist', { recursive: true, force: true });

const common = {
  bundle: true,
  minify: production,
  sourcemap: !production,
  logLevel: 'info',
};

const contexts = await Promise.all([
  esbuild.context({
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    external: ['vscode'],
  }),
  esbuild.context({
    ...common,
    entryPoints: ['src/flow/worker.ts'],
    outfile: 'dist/flowWorker.js',
    platform: 'node',
    format: 'cjs',
    target: 'node18',
  }),
  esbuild.context({
    ...common,
    entryPoints: ['webview/flow/main.ts'],
    outfile: 'dist/flow.js',
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
  }),
  esbuild.context({
    ...common,
    entryPoints: ['webview/main.ts'],
    outfile: 'dist/webview.js',
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
  }),
]);

if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
} else {
  await Promise.all(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
}
