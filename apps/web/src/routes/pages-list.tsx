// "All pages", a tag, a collection: the workspace's pages through a saved or temporary view.
import { TAGS_PROPERTY, dbColor, type DbView } from '@novio/shared';
import { Bookmark, Tag, Trash2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams } from 'react-router';
import { OPTION_COLORS } from '@/components/database/colors';
import { defaultPagesView } from '@/components/database/pages-view';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  useCollectionMutations,
  useCollections,
  usePagePropertiesMutation,
  usePageProperties,
} from '@/lib/page-properties';
import { cn } from '@/lib/utils';
import { useWorkspaceContext } from './outlet-context';

const PagesView = lazy(() => import('@/components/database/pages-view'));

function Layout({
  icon,
  title,
  actions,
  children,
}: {
  icon: ReactNode;
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { sidebarCollapsed } = useWorkspaceContext();
  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <header
        className={cn(
          'flex h-11 shrink-0 items-center gap-2 px-3 pl-12',
          !sidebarCollapsed && 'md:pl-3',
        )}
      >
        <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>
        <div className="min-w-0 flex-1 truncate text-sm font-medium">{title}</div>
        {actions}
      </header>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1220px] px-6 pb-24 pt-6 md:px-12">
          <Suspense fallback={null}>{children}</Suspense>
        </div>
      </div>
    </div>
  );
}

/** Customizable view of all the pages (table / board / calendar, filters, tags): a library tab. */
export function CustomPagesView() {
  const { t } = useTranslation();
  const { workspace } = useWorkspaceContext();
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const editable = workspace.role !== 'guest';
  const [view, setView] = useState<DbView>(
    () => user?.preferences.allPagesView ?? defaultPagesView(t('allPages.title')),
  );
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { create } = useCollectionMutations(workspace.id);
  const [name, setName] = useState('');

  const change = (next: DbView) => {
    setView(next);
    clearTimeout(timer.current);
    // Remembered in the profile (synced between devices).
    timer.current = setTimeout(
      () => void api.me.update({ preferences: { allPagesView: next } }).then(setUser, () => {}),
      800,
    );
  };

  return (
    <div>
      {editable && (
        <div className="mb-3 flex justify-end">
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="sm">
                <Bookmark /> {t('allPages.saveAsCollection')}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 space-y-2 p-3">
              <form
                className="space-y-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!name.trim()) return;
                  create.mutate(
                    { name: name.trim(), view: { ...view, id: 'collection', name: name.trim() } },
                    { onSuccess: (c) => void navigate(`/w/${workspace.id}/collections/${c.id}`) },
                  );
                }}
              >
                <input
                  autoFocus
                  aria-label={t('collections.name')}
                  placeholder={t('collections.name')}
                  className="w-full rounded border bg-background px-2 py-1 text-sm"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <Button type="submit" size="sm" disabled={!name.trim()}>
                  {t('allPages.saveAsCollection')}
                </Button>
              </form>
            </PopoverContent>
          </Popover>
        </div>
      )}
      <Suspense fallback={null}>
        <PagesView
          workspaceId={workspace.id}
          view={view}
          onViewChange={change}
          editable={editable}
        />
      </Suspense>
    </div>
  );
}

export function TagPage() {
  const { t } = useTranslation();
  const { tagId = '' } = useParams();
  const { workspace } = useWorkspaceContext();
  const navigate = useNavigate();
  const editable = workspace.role !== 'guest';
  const schema = usePageProperties(workspace.id);
  const save = usePagePropertiesMutation(workspace.id);
  const tagsProp = schema.data?.properties.find((p) => p.id === TAGS_PROPERTY);
  const tag = tagsProp?.options?.find((o) => o.id === tagId);
  const [view, setView] = useState<DbView>(() => ({
    ...defaultPagesView(''),
    filters: [{ propertyId: TAGS_PROPERTY, op: 'contains', value: tagId }],
  }));
  useEffect(() => {
    setView((v) => ({
      ...v,
      filters: [{ propertyId: TAGS_PROPERTY, op: 'contains', value: tagId }],
    }));
  }, [tagId]);
  if (schema.isSuccess && !tag) return <Navigate to={`/w/${workspace.id}/all`} replace />;
  if (!tag || !tagsProp) return null;

  const updateTag = (patch: Partial<typeof tag>) =>
    save.mutate(
      schema.data!.properties.map((p) =>
        p.id === TAGS_PROPERTY
          ? { ...p, options: p.options!.map((o) => (o.id === tag.id ? { ...o, ...patch } : o)) }
          : p,
      ),
    );
  return (
    <Layout
      icon={<Tag />}
      title={
        <span className={cn('rounded px-1.5 py-0.5 text-sm', OPTION_COLORS[tag.color])}>
          {tag.name}
        </span>
      }
      actions={
        editable && (
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="sm">
                {t('tags.edit')}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 space-y-2 p-3">
              <input
                aria-label={t('tags.name')}
                defaultValue={tag.name}
                className="w-full rounded border bg-background px-2 py-1 text-sm"
                onBlur={(e) =>
                  e.target.value.trim() &&
                  e.target.value.trim() !== tag.name &&
                  updateTag({ name: e.target.value.trim() })
                }
              />
              <div
                className="flex flex-wrap gap-1"
                role="radiogroup"
                aria-label={t('database.color')}
              >
                {dbColor.options.map((c) => (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={tag.color === c}
                    aria-label={t(`database.colors.${c}`)}
                    onClick={() => updateTag({ color: c })}
                    className={cn(
                      'size-6 rounded',
                      OPTION_COLORS[c],
                      tag.color === c && 'ring-2 ring-primary',
                    )}
                  />
                ))}
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive"
                onClick={() => {
                  if (!window.confirm(t('tags.deleteConfirm', { name: tag.name }))) return;
                  save.mutate(
                    schema.data!.properties.map((p) =>
                      p.id === TAGS_PROPERTY
                        ? { ...p, options: p.options!.filter((o) => o.id !== tag.id) }
                        : p,
                    ),
                  );
                  void navigate(`/w/${workspace.id}/all`);
                }}
              >
                <Trash2 /> {t('tags.delete')}
              </Button>
            </PopoverContent>
          </Popover>
        )
      }
    >
      <PagesView
        workspaceId={workspace.id}
        view={view}
        onViewChange={setView}
        editable={editable}
      />
    </Layout>
  );
}

export function CollectionPage() {
  const { t } = useTranslation();
  const { collectionId = '' } = useParams();
  const { workspace } = useWorkspaceContext();
  const navigate = useNavigate();
  const collections = useCollections(workspace.id);
  const { update, remove } = useCollectionMutations(workspace.id);
  const collection = collections.data?.find((c) => c.id === collectionId);
  useEffect(() => {
    if (collection) document.title = `${collection.name} · Novio`;
  }, [collection]);
  if (collections.isSuccess && !collection)
    return <Navigate to={`/w/${workspace.id}/all`} replace />;
  if (!collection) return null;
  return (
    <Layout
      icon={<Bookmark />}
      title={
        <input
          key={collection.id}
          aria-label={t('collections.name')}
          defaultValue={collection.name}
          className="w-full bg-transparent outline-none"
          onBlur={(e) =>
            e.target.value.trim() &&
            e.target.value.trim() !== collection.name &&
            update.mutate({ id: collection.id, body: { name: e.target.value.trim() } })
          }
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      }
      actions={
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('collections.delete')}
          title={t('collections.delete')}
          onClick={() => {
            if (!window.confirm(t('collections.deleteConfirm', { name: collection.name }))) return;
            remove.mutate(collection.id, {
              onSuccess: () => void navigate(`/w/${workspace.id}/all`),
            });
          }}
        >
          <Trash2 />
        </Button>
      }
    >
      <PagesView
        key={collection.id}
        workspaceId={workspace.id}
        view={collection.view}
        onViewChange={(view) => update.mutate({ id: collection.id, body: { view } })}
        editable
      />
    </Layout>
  );
}
