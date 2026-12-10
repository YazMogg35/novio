// Single-file builds for the mobile app (`pnpm build:embed`): the page editor (dist-embed/embed.html)
// and the whiteboard (dist-embed-whiteboard/embed-whiteboard.html).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { excalidrawWithoutCdn } from './vite.excalidraw';

// Same languages as the web editor (the code block schema must not differ), without Shiki.
const { codeBlockOptions } = await import('@blocknote/code-block');
const codeBlockStub = `export const codeBlockOptions = ${JSON.stringify(codeBlockOptions)};
export const syntaxHighlighter = null;`;

/** Swaps @blocknote/code-block for a stub without the Shiki highlighter (several megabytes). */
function withoutHighlighter(): Plugin {
  return {
    name: 'novio-embed-code-block',
    enforce: 'pre',
    resolveId(source) {
      if (source === '@blocknote/code-block') return '\0novio-code-block';
      // No service worker inside the app's WebView.
      if (source === 'virtual:pwa-register') return '\0novio-no-pwa';
      return null;
    },
    load(id) {
      if (id === '\0novio-code-block') return codeBlockStub;
      return id === '\0novio-no-pwa' ? 'export const registerSW = () => () => {};' : null;
    },
  };
}

/**
 * Security policy of the embedded page. The app loads it as a string, without the headers Caddy
 * adds to the web app: the same rules are written in the file itself. Only the script of the
 * file runs (by its hash), nothing is framed and nothing loads from another site, so content
 * written by another person in a page or a whiteboard cannot run code in the app.
 */
function embedSecurityPolicy(): Plugin {
  let outDir = '';
  return {
    name: 'novio-embed-csp',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      for (const name of readdirSync(outDir).filter((n) => n.endsWith('.html'))) {
        const file = join(outDir, name);
        const html = readFileSync(file, 'utf8');
        // Tags as the browser reads them: a script ends at the first closing tag, so what looks
        // like a tag inside the code is part of that script.
        const tags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
        if (tags.length === 0 || tags.some((m) => /\bsrc=/.test(m[1]!)))
          throw new Error(`${name}: inline scripts only expected (single-file build)`);
        const scripts = tags.map((m) => m[2]!);
        const hashes = scripts.map(
          (code) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`,
        );
        const policy = [
          "default-src 'none'",
          `script-src ${hashes.join(' ')}`,
          "style-src 'unsafe-inline'",
          "img-src 'self' data: blob:",
          "media-src 'self' blob:",
          "font-src 'self' data:",
          // The server the app is connected to (API, and its WebSocket).
          "connect-src 'self' ws: wss:",
          "worker-src 'self' blob:",
          "frame-src 'none'",
          "object-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
        ].join('; ');
        if (!html.includes('<head>')) throw new Error(`${name}: <head> not found`);
        writeFileSync(
          file,
          html.replace(
            '<head>',
            `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`,
          ),
        );
      }
    },
  };
}

const whiteboard = process.env.EMBED_TARGET === 'whiteboard';

export default defineConfig({
  plugins: [
    withoutHighlighter(),
    excalidrawWithoutCdn(),
    react(),
    tailwindcss(),
    viteSingleFile(),
    embedSecurityPolicy(),
  ],
  publicDir: false,
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    // One React for the app and Excalidraw (as in vite.config.ts).
    dedupe: ['react', 'react-dom'],
  },
  build: {
    // Two files: the text editor (embed.html) and the whiteboard (EMBED_TARGET=whiteboard).
    outDir: whiteboard ? 'dist-embed-whiteboard' : 'dist-embed',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 20_000,
    rollupOptions: {
      input: fileURLToPath(
        new URL(whiteboard ? './embed-whiteboard.html' : './embed.html', import.meta.url),
      ),
    },
  },
});
