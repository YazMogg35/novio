// App icons from the repository logo (same crop as apps/web/scripts/generate-icons.mjs).
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../web/package.json', import.meta.url));
const sharp = require('sharp');
const src = new URL('../../../logo.png', import.meta.url).pathname;
const out = (name) => new URL(`../assets/${name}`, import.meta.url).pathname;
const square = { left: 248, top: 240, width: 760, height: 760 };
const base = sharp(src).extract(square);

await base.clone().resize(1024, 1024).png().toFile(out('icon.png'));
await base.clone().resize(48, 48).png().toFile(out('favicon.png'));
await base.clone().resize(1024, 1024).png().toFile(out('splash-icon.png'));
// Android adaptive icon: the mark inside the 66 % safe zone, on a black background.
await base
  .clone()
  .resize(620, 620)
  .extend({ top: 202, bottom: 202, left: 202, right: 202, background: '#000000' })
  .png()
  .toFile(out('android-icon-foreground.png'));
await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#000000' } })
  .png()
  .toFile(out('android-icon-background.png'));
await base
  .clone()
  .resize(620, 620)
  .grayscale()
  .extend({
    top: 202,
    bottom: 202,
    left: 202,
    right: 202,
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  })
  .png()
  .toFile(out('android-icon-monochrome.png'));
console.log('icons generated');
