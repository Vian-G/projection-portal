import { resolve } from 'node:path';
import { rolldown } from './vintage/node_modules/rolldown/dist/index.mjs';
const three = resolve('work/vintage/node_modules/three/build/three.module.js');
const bundle = await rolldown({
  input: resolve(process.argv[2] || 'outputs/portal/src/main.ts'),
  resolve: { alias: { three } },
});
await bundle.write({ file: process.argv[3] || 'outputs/portal/web/portal.js', format: 'iife', minify: true });
await bundle.close();
