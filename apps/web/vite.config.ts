import { cpSync, existsSync, readFileSync, statSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { excalidrawWithoutCdn } from './vite.excalidraw';

/** Fonts of the whiteboard (Excalidraw), served at /excalidraw/fonts (no CDN under our CSP). */
const excalidrawFonts = fileURLToPath(
  new URL('./node_modules/@excalidraw/excalidraw/dist/prod/fonts', import.meta.url),
);
/** Built files the whiteboard loads (its chunk and what it imports statically), from the manifest. */
let outDirOfBuild = 'dist';
function whiteboardFiles(): Set<string> {
  type Chunk = { file: string; css?: string[]; imports?: string[] };
  const manifestPath = join(outDirOfBuild, '.vite', 'manifest.json');
  const files = new Set<string>();
  if (!existsSync(manifestPath)) return files;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, Chunk>;
  const visit = (key: string) => {
    const chunk = manifest[key];
    if (!chunk || files.has(chunk.file)) return;
    files.add(chunk.file);
    for (const css of chunk.css ?? []) files.add(css);
    for (const imported of chunk.imports ?? []) visit(imported);
  };
  visit('src/components/whiteboard/whiteboard.tsx');
  return files;
}

function whiteboardFonts(): Plugin {
  let outDir = 'dist';
  return {
    name: 'novio-whiteboard-fonts',
    configResolved(config) {
      outDir = config.build.outDir;
      outDirOfBuild = join(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/excalidraw/fonts', (req, res, next) => {
        const file = normalize(join(excalidrawFonts, decodeURIComponent(req.url!.split('?')[0]!)));
        if (!file.startsWith(excalidrawFonts) || !existsSync(file) || !statSync(file).isFile())
          return next();
        res.setHeader('content-type', 'font/woff2');
        res.end(readFileSync(file));
      });
    },
    writeBundle() {
      cpSync(excalidrawFonts, join(outDir, 'excalidraw', 'fonts'), { recursive: true });
    },
  };
}

const apiTarget = process.env.VITE_DEV_API ?? 'http://127.0.0.1:3000';
const collabTarget = process.env.VITE_DEV_COLLAB ?? 'ws://127.0.0.1:3001';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    whiteboardFonts(),
    excalidrawWithoutCdn(),
    VitePWA({
      // Registered from main.tsx (the CSP forbids inline scripts).
      injectRegister: false,
      registerType: 'autoUpdate',
      includeAssets: ['favicon-32.png', 'apple-touch-icon.png', 'logo-mark.png', 'theme-init.js'],
      manifest: {
        name: 'Novio',
        short_name: 'Novio',
        description: 'Vos notes, auto-hébergées.',
        lang: 'fr',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#191919',
        theme_color: '#191919',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // The editor chunk (BlockNote + Mantine) is large but must work offline.
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,png,svg,woff2}'],
        // Code-highlighting grammars and editor translations are large and rarely used: they are
        // cached at runtime (below) when first loaded instead of being downloaded at install.
        manifestTransforms: [
          async (entries) => ({
            manifest: entries.filter(
              (e) =>
                e.size <= 60 * 1024 ||
                /^assets\/(index|schema|native|module|inter)[-.]/.test(e.url) ||
                // The whiteboard: usable offline even if never opened on this device.
                whiteboardFiles().has(e.url) ||
                !e.url.startsWith('assets/'),
            ),
            warnings: [],
          }),
        ],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/collab/],
        cleanupOutdatedCaches: true,
        // A new version takes over the open pages at once (autoUpdate then reloads them) instead of
        // waiting for the next launch while the old one asks for files that no longer exist.
        skipWaiting: true,
        clientsClaim: true,
        // Chinese whiteboard font (13 MB in small files): cached when first used (below).
        globIgnores: ['excalidraw/fonts/Xiaolai/**'],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && url.pathname.startsWith('/excalidraw/fonts/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'novio-whiteboard-fonts',
              expiration: { maxEntries: 120, maxAgeSeconds: 180 * 24 * 3600 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/assets/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'novio-assets',
              expiration: { maxEntries: 200, maxAgeSeconds: 90 * 24 * 3600 },
              cacheableResponse: { statuses: [200] },
              // Never keep the application page in place of a missing script.
              plugins: [
                {
                  cacheWillUpdate: async ({ response }) =>
                    response.headers.get('content-type')?.includes('text/html') ? null : response,
                },
              ],
            },
          },
          {
            // File contents: signed URLs change, the file id does not.
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && /^\/api\/files\/[^/]+\/content$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'novio-files',
              expiration: { maxEntries: 300, maxAgeSeconds: 30 * 24 * 3600 },
              cacheableResponse: { statuses: [200] },
              plugins: [{ cacheKeyWillBeUsed: async ({ request }) => request.url.split('?')[0]! }],
            },
          },
          {
            // Read-only API data (tree, pages, profile): fresh when online, cached copy offline.
            urlPattern: ({ url, request, sameOrigin }) =>
              sameOrigin &&
              request.method === 'GET' &&
              url.pathname.startsWith('/api/') &&
              !url.pathname.startsWith('/api/events') &&
              !url.pathname.startsWith('/api/auth/') &&
              !url.pathname.startsWith('/api/public/'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'novio-api',
              networkTimeoutSeconds: 6,
              expiration: { maxEntries: 500, maxAgeSeconds: 30 * 24 * 3600 },
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    // One React for the app and the whiteboard (Excalidraw), also in the dev pre-bundling.
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    // Loaded on demand: pre-bundled up front, with the shared React.
    include: ['@excalidraw/excalidraw'],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false },
      '/collab': { target: collabTarget, ws: true },
    },
  },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 2500,
    // .vite/manifest.json: the files the whiteboard needs, precached for offline use (below).
    manifest: true,
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
  },
} as never);
