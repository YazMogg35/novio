import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { useAuth } from '@/lib/auth';
import { AppLayout } from '@/routes/app-layout';
import { AskPage } from '@/routes/ask';
import { HomePage } from '@/routes/home';
import { InvitePage } from '@/routes/invite';
import { JournalPage } from '@/routes/journal';
import { LibraryPage } from '@/routes/library';
import { CollectionPage, TagPage } from '@/routes/pages-list';
import { LoginPage } from '@/routes/login';
import { PageView } from '@/routes/page-view';
import { OAuthConsentPage } from '@/routes/oauth-consent';
import { PublicPageView } from '@/routes/public-page';
import { ForgotPasswordPage, ResetPasswordPage } from '@/routes/password-reset';
import { RegisterPage } from '@/routes/register';
import { TrashPage } from '@/routes/trash';

const SettingsPage = lazy(() =>
  import('@/routes/settings').then((m) => ({ default: m.SettingsPage })),
);

function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return null;
  if (status === 'anonymous')
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return children;
}

export function App() {
  const { status } = useAuth();
  if (status === 'loading') {
    return <div className="flex h-full items-center justify-center" aria-busy="true" />;
  }
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/s/:token/:pageId?" element={<PublicPageView />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route
        path="/oauth/authorize"
        element={
          <RequireAuth>
            <OAuthConsentPage />
          </RequireAuth>
        }
      />
      <Route
        path="/settings/:section?"
        element={
          <RequireAuth>
            <Suspense fallback={null}>
              <SettingsPage />
            </Suspense>
          </RequireAuth>
        }
      />
      <Route
        element={
          <RequireAuth>
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route path="/" element={null} />
        <Route path="/w/:workspaceId" element={<HomePage />} />
        <Route path="/w/:workspaceId/p/:pageId" element={<PageView />} />
        <Route path="/w/:workspaceId/trash" element={<TrashPage />} />
        <Route path="/w/:workspaceId/journal/:date?" element={<JournalPage />} />
        <Route path="/w/:workspaceId/all" element={<LibraryPage />} />
        <Route path="/w/:workspaceId/ai/:conversationId?" element={<AskPage />} />
        <Route path="/w/:workspaceId/tags/:tagId" element={<TagPage />} />
        <Route path="/w/:workspaceId/collections/:collectionId" element={<CollectionPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
