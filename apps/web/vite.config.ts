import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const apiTarget = process.env.VITE_DEV_API ?? 'http://127.0.0.1:3000';
const collabTarget = process.env.VITE_DEV_COLLAB ?? 'ws://127.0.0.1:3001';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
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
        runtimeCaching: [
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
    chunkSizeWarningLimit: 1500,
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
  },
} as never);
