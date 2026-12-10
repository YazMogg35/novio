import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import type { PublicPage } from '@novio/shared';
import { fileUrlResolver } from '@/components/editor/file-urls';
import { Logo } from '@/components/logo';
import { PublicDatabase, PublicRowProperties } from '@/components/database/public-database';
import { PageIcon } from '@/components/page-icon';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { pageWidthClass } from '@/lib/page-width';
import { setWhiteboardAssetPath } from '@/lib/whiteboard-assets';

const StaticViewer = lazy(() => import('@/components/editor/static-viewer'));
const PublicWhiteboard = lazy(() => {
  setWhiteboardAssetPath();
  return import('@/components/whiteboard/public-whiteboard');
});

/** Published page (`/s/:token` and `/s/:token/:pageId`), readable without an account. */
export function PublicPageView() {
  const { t, i18n } = useTranslation();
  const { token = '', pageId } = useParams();
  const page = useQuery({
    queryKey: ['public', token, pageId],
    queryFn: () => api.publicPages.get(token, pageId),
    retry: false,
  });

  useEffect(() => {
    document.title = page.data
      ? `${page.data.page.title || t('common.untitled')} · Novio`
      : 'Novio';
  }, [page.data, t]);

  const resolveFileUrl = useMemo(
    () => fileUrlResolver((id) => api.publicPages.fileUrl(token, id)),
    [token],
  );
  const links = useMemo(() => linksFor(token, page.data), [token, page.data]);

  if (page.isError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <Logo className="h-10" />
        <p className="text-sm text-muted-foreground">{t('publicPage.notFound')}</p>
      </div>
    );
  }
  if (!page.data) return null;
  const { page: p, breadcrumb, children, ydoc } = page.data;

  return (
    <div className="min-h-full overflow-y-auto">
      <header className="flex h-11 items-center gap-1 px-4 text-sm text-muted-foreground print:hidden">
        <nav className="flex min-w-0 flex-1 items-center gap-1" aria-label={t('common.breadcrumb')}>
          {[...breadcrumb, { id: p.id, title: p.title, icon: p.icon }].map((c, i, all) => (
            <span key={c.id} className="flex min-w-0 items-center gap-1">
              <Link
                to={c.id === page.data.rootId ? `/s/${token}` : `/s/${token}/${c.id}`}
                className={cn(
                  'flex min-w-0 items-center gap-1 rounded px-1 py-0.5 hover:bg-muted',
                  i === all.length - 1 && 'text-foreground',
                )}
              >
                {c.icon && <span>{c.icon}</span>}
                <span className="max-w-40 truncate">{c.title || t('common.untitled')}</span>
              </Link>
              {i < all.length - 1 && <span className="opacity-50">/</span>}
            </span>
          ))}
        </nav>
        <span className="hidden items-center gap-1.5 text-xs sm:flex">
          <Logo className="h-4" /> {t('publicPage.poweredBy')}
        </span>
      </header>
      {p.coverUrl && (
        <div className="h-[30vh] max-h-80 min-h-40 w-full overflow-hidden bg-muted">
          <img
            src={p.coverUrl}
            alt=""
            className="size-full object-cover"
            style={{ objectPosition: `center ${p.coverOffset}%` }}
          />
        </div>
      )}
      <main
        className={cn(
          'mx-auto px-6 pb-32 md:px-24',
          pageWidthClass(
            p.kind === 'whiteboard' ? 'full' : (p.width ?? (p.fullWidth ? 'full' : 'normal')),
          ),
          p.coverUrl ? (p.icon ? '-mt-10' : 'pt-8') : 'pt-16',
        )}
      >
        {p.icon && <div className="mb-2 text-[72px] leading-none">{p.icon}</div>}
        <h1 className="text-[40px] font-bold leading-tight tracking-tight">
          {p.title || t('common.untitled')}
        </h1>
        <p className="mt-1 text-xs text-muted-foreground">
          {t('publicPage.updated', {
            date: new Date(p.updatedAt).toLocaleDateString(i18n.language, { dateStyle: 'long' }),
          })}
        </p>
        {page.data.row && (
          <PublicRowProperties
            properties={page.data.row.properties}
            values={page.data.row.values}
          />
        )}
        {p.kind === 'folder' ? null : page.data.database ? (
          <PublicDatabase token={token} {...page.data.database} />
        ) : p.kind === 'whiteboard' ? (
          <div className="mt-4 h-[75vh] overflow-hidden rounded-lg border">
            <Suspense fallback={null}>
              <PublicWhiteboard pageId={p.id} ydoc={ydoc} resolveFileUrl={resolveFileUrl} />
            </Suspense>
          </div>
        ) : (
          <div className="mt-4">
            <Suspense fallback={null}>
              <StaticViewer key={p.id} ydoc={ydoc} resolveFileUrl={resolveFileUrl} links={links} />
            </Suspense>
          </div>
        )}
        {children.length > 0 && (
          <section className="mt-10">
            <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t('publicPage.subpages')}
            </h2>
            <ul className="space-y-0.5">
              {children.map((c) => (
                <li key={c.id}>
                  <Link
                    to={`/s/${token}/${c.id}`}
                    className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted"
                  >
                    <PageIcon icon={c.icon} kind={c.kind} />
                    <span className="truncate">{c.title || t('common.untitled')}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}

/** Page links inside a published page stay within the shared tree. */
function linksFor(token: string, data: PublicPage | undefined) {
  const shared = new Set(data?.sharedPageIds ?? []);
  const known = new Map(
    [...(data?.children ?? []), ...(data?.breadcrumb ?? [])].map((c) => [c.id, c]),
  );
  return {
    pageInfo: (id: string) => known.get(id),
    hrefFor: (id: string) =>
      shared.has(id) ? (id === data?.rootId ? `/s/${token}` : `/s/${token}/${id}`) : null,
  };
}
