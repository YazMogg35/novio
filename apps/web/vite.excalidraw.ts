import type { Plugin } from 'vite';

const FALLBACK = /(\w+)\.push\(new URL\((\w+),(\w+)\.ASSETS_FALLBACK_URL\)\)/;

/**
 * Excalidraw always adds a CDN (esm.sh) after EXCALIDRAW_ASSET_PATH in the sources of its fonts:
 * blocked by our security policy on the web, really requested in the mobile app's WebView. Only the
 * fonts served by Novio are kept (the build fails if a new version changes this code).
 */
export function excalidrawWithoutCdn(): Plugin {
  return {
    name: 'novio-excalidraw-without-cdn',
    apply: 'build',
    transform(code, id) {
      if (!id.includes('@excalidraw/excalidraw') || !code.includes('ASSETS_FALLBACK_URL')) return;
      if (!FALLBACK.test(code))
        this.error(`Excalidraw: fonts CDN fallback not found in ${id} (update vite.excalidraw.ts)`);
      return { code: code.replace(FALLBACK, 'void 0'), map: null };
    },
  };
}
