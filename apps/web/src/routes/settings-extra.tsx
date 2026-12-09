// Settings: editor preferences, keyboard shortcuts, storage, archived workspaces.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UserPreferences, Workspace } from '@novio/shared';
import { Archive, ArchiveRestore } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { ConnectorRightsDialog } from '@/components/connector-rights';
import { Button } from '@/components/ui/button';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useWorkspaces } from '@/lib/queries';
import { defaultWidth, PAGE_WIDTHS } from '@/lib/page-width';
import { cn } from '@/lib/utils';

function Card({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section>
      <h2 className="text-base font-semibold">{title}</h2>
      {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      <div className="mt-4 border-t pt-4">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <div>
        <div className="text-sm font-medium">{label}</div>
        {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

export function EditorSection() {
  const { t } = useTranslation();
  const { user, setUser } = useAuth();
  const prefs = user?.preferences.editor ?? {};
  const save = async (patch: NonNullable<UserPreferences['editor']>) => {
    if (!user) return;
    const editor = { ...prefs, ...patch };
    // Applied at once, then confirmed by the server.
    setUser({ ...user, preferences: { ...user.preferences, editor } });
    try {
      setUser(await api.me.update({ preferences: { editor } }));
    } catch (err) {
      setUser(user);
      toast.error(errorMessage(err));
    }
  };
  const font = prefs.font ?? 'sans';
  return (
    <Card title={t('editorSettings.title')} description={t('editorSettings.description')}>
      <Row label={t('editorSettings.font')}>
        <div role="radiogroup" aria-label={t('editorSettings.font')} className="flex gap-2">
          {(['sans', 'serif', 'mono'] as const).map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={font === f}
              onClick={() => void save({ font: f })}
              className={cn(
                'flex w-20 flex-col items-center gap-1 rounded-lg border p-2 text-xs',
                font === f ? 'border-primary ring-1 ring-primary' : 'hover:bg-muted',
              )}
            >
              <span
                className="text-xl"
                style={{
                  fontFamily:
                    f === 'serif'
                      ? 'ui-serif, Georgia, serif'
                      : f === 'mono'
                        ? 'ui-monospace, monospace'
                        : undefined,
                }}
              >
                Aa
              </span>
              {t(`editorSettings.fonts.${f}`)}
            </button>
          ))}
        </div>
      </Row>
      <Row label={t('editorSettings.width')} hint={t('editorSettings.widthHint')}>
        <div className="flex gap-2" role="radiogroup" aria-label={t('editorSettings.width')}>
          {PAGE_WIDTHS.map((w) => (
            <button
              key={w}
              role="radio"
              aria-checked={defaultWidth(prefs) === w}
              onClick={() => void save({ width: w, fullWidth: w === 'full' })}
              className={cn(
                'whitespace-nowrap rounded-md border px-3 py-1.5 text-sm',
                defaultWidth(prefs) === w && 'border-primary bg-primary/10 font-medium',
              )}
            >
              {t(`page.width.${w}`)}
            </button>
          ))}
        </div>
      </Row>
      <Row label={t('editorSettings.spellcheck')}>
        <input
          type="checkbox"
          aria-label={t('editorSettings.spellcheck')}
          className="size-4 accent-primary"
          checked={prefs.spellcheck ?? true}
          onChange={(e) => void save({ spellcheck: e.target.checked })}
        />
      </Row>
    </Card>
  );
}

export function ShortcutsSection() {
  const { t } = useTranslation();
  const mod = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl';
  const groups: { title: string; items: [string, string][] }[] = [
    {
      title: t('shortcuts.general'),
      items: [
        [`${mod} K`, t('shortcuts.search')],
        [t('shortcuts.middleClick'), t('shortcuts.newTab')],
      ],
    },
    {
      title: t('shortcuts.editing'),
      items: [
        ['/', t('shortcuts.slash')],
        ['@', t('shortcuts.mention')],
        [t('shortcuts.space'), t('shortcuts.ai')],
        [`${mod} B`, t('shortcuts.bold')],
        [`${mod} I`, t('shortcuts.italic')],
        [`${mod} U`, t('shortcuts.underline')],
        [`${mod} Z`, t('shortcuts.undo')],
        [`${mod} Shift Z`, t('shortcuts.redo')],
        ['Tab / Shift Tab', t('shortcuts.indent')],
      ],
    },
    {
      title: t('shortcuts.markdown'),
      items: [
        ['#  ##  ###', t('shortcuts.headings')],
        ['-  *', t('shortcuts.bullets')],
        ['1.', t('shortcuts.numbered')],
        ['[ ]', t('shortcuts.checklist')],
        ['```', t('shortcuts.code')],
      ],
    },
  ];
  return (
    <>
      {groups.map((g) => (
        <Card key={g.title} title={g.title}>
          <dl className="divide-y">
            {g.items.map(([keys, label]) => (
              <div key={label} className="flex items-center justify-between py-2 text-sm">
                <dt>{label}</dt>
                <dd>
                  <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">
                    {keys}
                  </kbd>
                </dd>
              </div>
            ))}
          </dl>
        </Card>
      ))}
    </>
  );
}

const formatBytes = (n: number, locale: string) => {
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: i ? 1 : 0 }).format(v)} ${units[i]}`;
};

export function StorageCard({ workspace }: { workspace: Workspace }) {
  const { t, i18n } = useTranslation();
  const usage = useQuery({
    queryKey: ['storage', workspace.id],
    queryFn: () => api.workspaces.storage(workspace.id),
    enabled: workspace.role !== 'guest',
  });
  if (workspace.role === 'guest' || !usage.data) return null;
  const { totalBytes, fileCount, byKind, largest } = usage.data;
  return (
    <Card title={t('storage.title')} description={t('storage.description')}>
      <p className="text-sm" data-testid="storage-total">
        {t('storage.total', { size: formatBytes(totalBytes, i18n.language), count: fileCount })}
      </p>
      {totalBytes > 0 && (
        <>
          <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
            {byKind.map((k, i) => (
              <div
                key={k.kind}
                style={{ width: `${(k.bytes / totalBytes) * 100}%` }}
                className={
                  ['bg-sky-500', 'bg-violet-500', 'bg-amber-500', 'bg-emerald-500', 'bg-stone-400'][
                    i % 5
                  ]
                }
              />
            ))}
          </div>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {byKind.map((k) => (
              <li key={k.kind}>
                {t(`storage.kinds.${k.kind}`)} : {formatBytes(k.bytes, i18n.language)} ({k.count})
              </li>
            ))}
          </ul>
          <h3 className="mt-4 text-sm font-medium">{t('storage.largest')}</h3>
          <ul className="mt-1 divide-y text-sm">
            {largest.map((f) => (
              <li key={f.id} className="flex items-center gap-3 py-1.5">
                <span className="min-w-0 flex-1 truncate">{f.filename}</span>
                {f.pageId && (
                  <Link
                    to={`/w/${workspace.id}/p/${f.pageId}`}
                    className="max-w-48 truncate text-xs text-primary hover:underline"
                  >
                    {f.pageTitle || t('common.untitled')}
                  </Link>
                )}
                <span className="w-20 text-right text-xs tabular-nums text-muted-foreground">
                  {formatBytes(f.size, i18n.language)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

function useArchive() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) =>
      api.workspaces.update(id, { archived }),
    onSuccess: (_w, { archived }) => {
      toast.success(archived ? t('archive.archived') : t('archive.restored'));
      void qc.invalidateQueries({ queryKey: ['workspaces'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
}

export function ArchiveButton({ workspace }: { workspace: Workspace }) {
  const { t } = useTranslation();
  const archive = useArchive();
  if (workspace.role !== 'owner' && workspace.role !== 'admin') return null;
  return workspace.archivedAt ? (
    <Button variant="outline" onClick={() => archive.mutate({ id: workspace.id, archived: false })}>
      <ArchiveRestore /> {t('archive.restore')}
    </Button>
  ) : (
    <Button
      variant="outline"
      onClick={() =>
        window.confirm(t('archive.confirm', { name: workspace.name })) &&
        archive.mutate({ id: workspace.id, archived: true })
      }
    >
      <Archive /> {t('archive.action')}
    </Button>
  );
}

export function ArchivedSection() {
  const { t } = useTranslation();
  const workspaces = useWorkspaces();
  const archive = useArchive();
  const archived = (workspaces.data ?? []).filter((w) => w.archivedAt);
  return (
    <Card title={t('archive.title')} description={t('archive.description')}>
      {archived.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('archive.empty')}</p>
      ) : (
        <ul className="divide-y">
          {archived.map((w) => (
            <li key={w.id} className="flex items-center gap-3 py-2 text-sm">
              <span className="flex size-6 items-center justify-center rounded bg-primary/15 text-xs font-semibold text-primary">
                {w.icon ?? w.name.charAt(0).toUpperCase()}
              </span>
              <Link to={`/w/${w.id}`} className="min-w-0 flex-1 truncate hover:underline">
                {w.name}
              </Link>
              {(w.role === 'owner' || w.role === 'admin') && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => archive.mutate({ id: w.id, archived: false })}
                >
                  <ArchiveRestore /> {t('archive.restore')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function MeetingsSection() {
  const { t } = useTranslation();
  const { user, setUser } = useAuth();
  const ai = useQuery({ queryKey: ['ai-status'], queryFn: () => api.ai.status() });
  const prefs = user?.preferences.meetings ?? {};
  const save = async (patch: NonNullable<UserPreferences['meetings']>) => {
    if (!user) return;
    const meetings = { ...prefs, ...patch };
    setUser({ ...user, preferences: { ...user.preferences, meetings } });
    try {
      setUser(await api.me.update({ preferences: { meetings } }));
    } catch (err) {
      setUser(user);
      toast.error(errorMessage(err));
    }
  };
  return (
    <Card title={t('meetings.settings')} description={t('meetings.settingsDescription')}>
      {ai.data && !ai.data.transcribe && (
        <p role="note" className="mb-3 rounded-md bg-muted px-3 py-2 text-sm">
          {t('meetings.unavailable')}
        </p>
      )}
      <Row label={t('meetings.summary')} hint={t('meetings.summaryHint')}>
        <input
          type="checkbox"
          aria-label={t('meetings.summary')}
          className="size-4 accent-primary"
          checked={prefs.summary ?? true}
          onChange={(e) => void save({ summary: e.target.checked })}
        />
      </Row>
      <Row label={t('meetings.tasks')} hint={t('meetings.tasksHint')}>
        <input
          type="checkbox"
          aria-label={t('meetings.tasks')}
          className="size-4 accent-primary"
          checked={prefs.tasks ?? true}
          onChange={(e) => void save({ tasks: e.target.checked })}
        />
      </Row>
      <Row label={t('meetings.language')}>
        <select
          aria-label={t('meetings.language')}
          className="rounded-md border bg-background px-2 py-1 text-sm"
          value={prefs.language ?? 'auto'}
          onChange={(e) => void save({ language: e.target.value })}
        >
          <option value="auto">{t('meetings.auto')}</option>
          {['fr', 'en', 'es', 'de', 'it', 'pt', 'nl'].map((code) => (
            <option key={code} value={code}>
              {new Intl.DisplayNames([code], { type: 'language' }).of(code)}
            </option>
          ))}
        </select>
      </Row>
    </Card>
  );
}

/** MCP connector: the address to give to Claude / ChatGPT, and the assistants connected. */
export function ConnectorsSection() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const url = `${location.origin}/api/mcp`;
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api.me.sessions() });
  const connected = (sessions.data ?? []).filter((s) => s.deviceType === 'mcp');
  const revoke = useMutation({
    mutationFn: (id: string) => api.me.revokeSession(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t('connectors.copied'));
    } catch {
      /* clipboard unavailable: the address stays visible */
    }
  };
  return (
    <>
      <Card title={t('connectors.title')} description={t('connectors.hint')}>
        <div className="flex items-center gap-2">
          <code
            className="min-w-0 flex-1 truncate rounded-md border bg-muted px-3 py-2 text-sm"
            data-testid="mcp-url"
          >
            {url}
          </code>
          <Button variant="secondary" onClick={() => void copy()}>
            {t('connectors.copy')}
          </Button>
        </div>
        <div className="mt-5 space-y-4 text-sm">
          <div>
            <p className="font-medium">Claude</p>
            <p className="mt-1 text-muted-foreground">{t('connectors.claude')}</p>
          </div>
          <div>
            <p className="font-medium">ChatGPT</p>
            <p className="mt-1 text-muted-foreground">{t('connectors.chatgpt')}</p>
          </div>
          <p className="text-muted-foreground">{t('connectors.privacy')}</p>
        </div>
      </Card>
      <Card title={t('connectors.connected')}>
        {connected.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('connectors.none')}</p>
        ) : (
          <ul className="divide-y" aria-label={t('connectors.connected')}>
            {connected.map((s) => (
              <li key={s.id} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{s.deviceName}</p>
                  <p className="text-xs text-muted-foreground">
                    {t('settings.lastActive', {
                      date: new Date(s.lastUsedAt).toLocaleString(i18n.language),
                    })}
                  </p>
                </div>
                <ConnectorRightsDialog sessionId={s.id} name={s.deviceName} />
                <Button variant="ghost" size="sm" onClick={() => revoke.mutate(s.id)}>
                  {t('connectors.disconnect')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
