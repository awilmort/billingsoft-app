// Bundles the API into dist/index.js, and the commands run from the Render shell (see the README)
// into dist/bootstrap-platform.js (the one-time platform bootstrap) and dist/dgii-check-signature.js.
// Workspace packages (@billingsoft/shared, TypeScript source) are inlined; every npm dependency stays
// external and is installed on the server as usual.
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies).filter((name) => !name.startsWith('@billingsoft/'));

await build({
  entryPoints: {
    index: 'src/index.ts',
    'bootstrap-platform': 'scripts/bootstrap-platform.ts',
    'dgii-check-signature': 'scripts/dgii-check-signature.ts',
  },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  external,
  logLevel: 'info',
});
