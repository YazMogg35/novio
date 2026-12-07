// Single-file build of the page editor for the mobile app (`pnpm build:embed` → dist-embed/embed.html).
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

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

export default defineConfig({
  plugins: [withoutHighlighter(), react(), tailwindcss(), viteSingleFile()],
  publicDir: false,
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    outDir: 'dist-embed',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 10_000,
    rollupOptions: { input: fileURLToPath(new URL('./embed.html', import.meta.url)) },
  },
});
