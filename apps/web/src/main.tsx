import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { Toaster } from 'sonner';
import './i18n';
import './index.css';
import { App } from './App';
import { ErrorBoundary, reloadForNewVersion } from './components/error-boundary';
import { AuthProvider } from './lib/auth';
import { enableDrawioEditing } from './lib/drawio';
import { registerServiceWorker } from './lib/pwa';
import { ThemeProvider, useTheme } from './lib/theme';

// Started offline: TanStack Query assumes online until an "offline" event, so paused mutations
// (renamed page…) would be sent, fail and be lost.
onlineManager.setOnline(navigator.onLine);

const queryClient = new QueryClient({
  defaultOptions: {
    // offlineFirst: requests still go out while offline so the service worker can answer from cache.
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      retry: 1,
      networkMode: 'offlineFirst',
    },
    mutations: { networkMode: 'offlineFirst' },
  },
});

void registerServiceWorker();
enableDrawioEditing();
// After a deployment, an open page may ask for a file of the previous version: reload instead.
window.addEventListener('vite:preloadError', (event) => {
  if (reloadForNewVersion()) event.preventDefault();
});

function ThemedToaster() {
  const { resolved } = useTheme();
  return <Toaster theme={resolved} position="bottom-right" />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <AuthProvider>
              <App />
            </AuthProvider>
          </BrowserRouter>
          <ThemedToaster />
        </QueryClientProvider>
      </ThemeProvider>
    </ErrorBoundary>
  </StrictMode>,
);
