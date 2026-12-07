// Builds the single-file page editor (apps/web, vite.embed.config.ts) and copies it into the app
// assets. Run before `expo export` / `expo prebuild` / EAS builds (pnpm --filter @novio/mobile embed).
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, statSync } from 'node:fs';

const web = new URL('../../web/', import.meta.url).pathname;
const target = new URL('../assets/editor/', import.meta.url).pathname;
if (!process.argv.includes('--no-build')) {
  execSync('pnpm build:embed', { cwd: web, stdio: 'inherit' });
}
mkdirSync(target, { recursive: true });
copyFileSync(`${web}dist-embed/embed.html`, `${target}editor.html`);
const kb = Math.round(statSync(`${target}editor.html`).size / 1024);
console.log(`assets/editor/editor.html (${kb} Ko)`);
