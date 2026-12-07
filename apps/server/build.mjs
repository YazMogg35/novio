// Bundles the server (and the workspace packages it imports) into dist/main.js.
// Third-party dependencies stay external and are installed by `pnpm deploy`, so every
// dependency of a bundled workspace package must also be a direct server dependency.
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const readPkg = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const pkg = readPkg('./package.json');
const external = Object.keys(pkg.dependencies).filter((d) => !d.startsWith('@novio/'));

for (const ws of ['../../packages/db/package.json', '../../packages/shared/package.json']) {
  const missing = Object.keys(readPkg(ws).dependencies ?? {}).filter((d) => !external.includes(d));
  if (missing.length) {
    console.error(`${ws}: add ${missing.join(', ')} to apps/server dependencies`);
    process.exit(1);
  }
}

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  external,
  logLevel: 'info',
});
