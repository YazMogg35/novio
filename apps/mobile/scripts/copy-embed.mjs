// Builds the single-file page editor and whiteboard (apps/web, vite.embed.config.ts) and copies them into the app
// assets. Run before `expo export` / `expo prebuild` / EAS builds (pnpm --filter @novio/mobile embed).
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, statSync } from 'node:fs';

const web = new URL('../../web/', import.meta.url).pathname;
const target = new URL('../assets/editor/', import.meta.url).pathname;
if (!process.argv.includes('--no-build')) {
  execSync('pnpm build:embed', { cwd: web, stdio: 'inherit' });
}
mkdirSync(target, { recursive: true });
for (const [source, name] of [
  ['dist-embed/embed.html', 'editor.html'],
  ['dist-embed-whiteboard/embed-whiteboard.html', 'whiteboard.html'],
]) {
  copyFileSync(`${web}${source}`, `${target}${name}`);
  const kb = Math.round(statSync(`${target}${name}`).size / 1024);
  console.log(`assets/editor/${name} (${kb} Ko)`);
}
