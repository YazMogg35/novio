import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Page, PagePermissionRole } from '@novio/shared';
import { Globe, Users } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { api, errorMessage } from '@/lib/api';

const roleSelect = 'h-8 rounded-md border border-input bg-background px-2 text-sm';

export function ShareDialog({ page }: { page: Page }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<PagePermissionRole>('read');
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const key = ['permissions', page.id];
  const permissions = useQuery({
    queryKey: key,
    queryFn: () => api.pages.permissions(page.id),
    enabled: open,
  });
  const members = useQuery({
    queryKey: ['members', page.workspaceId],
    queryFn: () => api.workspaces.members(page.workspaceId),
    enabled: open,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  const share = useMutation({
    mutationFn: () => api.pages.share(page.id, { email, role }),
    onSuccess: (res) => {
      if (res.status === 'granted') {
        toast.success(t('share.granted', { email }));
        setInviteUrl(null);
      } else {
        toast.success(t('share.invited', { email }));
        setInviteUrl(res.inviteUrl ?? null);
      }
      setEmail('');
      void refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const update = useMutation({
    mutationFn: ({ userId, r }: { userId: string; r: PagePermissionRole }) =>
      api.pages.updatePermission(page.id, userId, r),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.pages.removePermission(page.id, userId),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    share.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Users />
          {t('share.button')}
        </Button>
      </DialogTrigger>
      <DialogContent
        title={t('share.title', { title: page.title || t('common.untitled') })}
        description={t('share.hint')}
        className="max-w-lg"
      >
        <p className="mb-3 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
          {page.visibility === 'workspace' ? t('share.everyone') : t('share.privateNote')}
        </p>
        <form onSubmit={submit} className="flex gap-2">
          <Input
            type="email"
            required
            list="share-members"
            placeholder={t('share.email')}
            aria-label={t('share.email')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <datalist id="share-members">
            {members.data?.map((m) => (
              <option key={m.userId} value={m.email}>
                {m.name}
              </option>
            ))}
          </datalist>
          <select
            className={roleSelect}
            value={role}
            onChange={(e) => setRole(e.target.value as PagePermissionRole)}
            aria-label={t('common.access')}
          >
            <option value="read">{t('share.read')}</option>
            <option value="edit">{t('share.edit')}</option>
          </select>
          <Button type="submit" disabled={share.isPending}>
            {t('share.invite')}
          </Button>
        </form>
        {inviteUrl && (
          <div className="mt-3 rounded-lg border bg-muted/50 p-3 text-sm">
            <p className="text-muted-foreground">{t('share.inviteLink')}</p>
            <code className="mt-1 block break-all text-xs" data-testid="share-invite-link">
              {inviteUrl}
            </code>
          </div>
        )}
        <PublicLinkSection pageId={page.id} />
        <ul className="mt-4 max-h-72 divide-y overflow-y-auto">
          {permissions.data?.length === 0 && (
            <li className="py-3 text-sm text-muted-foreground">{t('share.none')}</li>
          )}
          {permissions.data?.map((p) => (
            <li key={p.userId} className="flex items-center gap-3 py-2.5">
              <span className="novio-avatar">{p.name.charAt(0).toUpperCase()}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{p.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {p.email}
                  {p.inherited && ` · ${t('share.inherited')}`}
                </p>
              </div>
              {p.inherited ? (
                <span className="text-xs text-muted-foreground">{t(`share.${p.role}`)}</span>
              ) : (
                <>
                  <select
                    className={roleSelect}
                    value={p.role}
                    onChange={(e) =>
                      update.mutate({ userId: p.userId, r: e.target.value as PagePermissionRole })
                    }
                    aria-label={`Accès de ${p.name}`}
                  >
                    <option value="read">{t('share.read')}</option>
                    <option value="edit">{t('share.edit')}</option>
                  </select>
                  <Button variant="ghost" size="sm" onClick={() => remove.mutate(p.userId)}>
                    {t('share.remove')}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

function PublicLinkSection({ pageId }: { pageId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = ['public-link', pageId];
  const link = useQuery({ queryKey: key, queryFn: () => api.pages.publicLink(pageId) });
  const set = (data: Awaited<ReturnType<typeof api.pages.publicLink>>) =>
    qc.setQueryData(key, data);
  const enable = useMutation({
    mutationFn: (includeSubpages: boolean) => api.pages.enablePublicLink(pageId, includeSubpages),
    onSuccess: set,
    onError: (err) => toast.error(errorMessage(err)),
  });
  const disable = useMutation({
    mutationFn: () => api.pages.disablePublicLink(pageId),
    onSuccess: () =>
      set({ enabled: false, url: null, includeSubpages: link.data?.includeSubpages ?? true }),
    onError: (err) => toast.error(errorMessage(err)),
  });
  if (!link.data) return null;
  const { enabled, url, includeSubpages } = link.data;

  return (
    <section className="mt-4 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <Globe className="size-4 text-muted-foreground" />
        <span className="flex-1 text-sm font-medium">{t('publicShare.title')}</span>
        {enabled ? (
          <Button size="sm" variant="ghost" onClick={() => disable.mutate()}>
            {t('publicShare.disable')}
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onClick={() => enable.mutate(includeSubpages)}>
            {t('publicShare.enable')}
          </Button>
        )}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{t('publicShare.hint')}</p>
      {enabled && url && (
        <>
          <div className="mt-2 flex items-center gap-2">
            <code
              className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs"
              data-testid="public-link"
            >
              {url}
            </code>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void navigator.clipboard
                  .writeText(url)
                  .then(() => toast.success(t('publicShare.copied')))
              }
            >
              {t('publicShare.copy')}
            </Button>
          </div>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={includeSubpages}
              onChange={(e) => enable.mutate(e.target.checked)}
            />
            {t('publicShare.subpages')}
          </label>
        </>
      )}
    </section>
  );
}
