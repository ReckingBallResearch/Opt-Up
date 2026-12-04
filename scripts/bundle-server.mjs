// Bundles the server (and the shared engine it uses) into one file for the desktop app: desktop/server.mjs.
import { build } from 'esbuild';

await build({
  entryPoints: ['server/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: 'desktop/server.mjs',
  // Express is CommonJS; give the ESM bundle a real require() for Node's built-in modules.
  banner: { js: "import { createRequire as __optupRequire } from 'node:module'; const require = __optupRequire(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
});
console.log('Bundled server -> desktop/server.mjs');
