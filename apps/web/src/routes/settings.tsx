import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Workspace } from '@novio/shared';
import {
  ArrowLeft,
  FileDown,
  KeyRound,
  Monitor,
  Moon,
  Smartphone,
  Sparkles,
  Sun,
} from 'lucide-react';
import { ExportDialog } from '@/components/export-dialog';
import { AiSettingsSection } from './ai-settings';
import {
  ArchiveButton,
  ArchivedSection,
  EditorSection,
  MeetingsSection,
  ShortcutsSection,
  ConnectorsSection,
  StorageCard,
} from './settings-extra';
import QRCode from 'qrcode';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { FormError } from '@/components/auth-layout';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useWorkspaces } from '@/lib/queries';
import { useTheme, type ThemePreference } from '@/lib/theme';
import { passkeysAvailable, registerPasskey } from '@/lib/passkeys';
import { cn, deviceName } from '@/lib/utils';

const LAST_WS_KEY = 'novio-last-workspace';

export function SettingsPage() {
  const { t } = useTranslation();
  const { section = 'account' } = useParams();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const workspaces = useWorkspaces();
  let lastWs: string | null = null;
  try {
    lastWs = localStorage.getItem(LAST_WS_KEY);
  } catch {
    /* storage unavailable */
  }
  // The workspace comes from the link (?ws=), so the page never shows a stale or wrong one.
  const wanted = searchParams.get('ws') ?? lastWs;
  const workspace = workspaces.data?.find((w) => w.id === wanted) ?? workspaces.data?.[0];
  const isWsAdmin = workspace && (workspace.role === 'owner' || workspace.role === 'admin');
  const isAdmin = user?.instanceRole === 'admin';

  const sections: { id: string; label: string; show: boolean }[] = [
    { id: 'account', label: t('settings.account'), show: true },
    { id: 'security', label: t('settings.security'), show: true },
    { id: 'editor', label: t('editorSettings.title'), show: true },
    { id: 'shortcuts', label: t('shortcuts.title'), show: true },
    { id: 'meetings', label: t('meetings.settings'), show: true },
    { id: 'connectors', label: t('connectors.section'), show: true },
    { id: 'workspace', label: t('workspace.section'), show: Boolean(workspace) },
    { id: 'members', label: t('settings.members'), show: Boolean(isWsAdmin) },
    { id: 'archived', label: t('archive.title'), show: true },
    { id: 'admin', label: t('settings.admin'), show: isAdmin },
    { id: 'ai', label: t('ai.admin.title'), show: isAdmin },
  ];
  // Sections depending on the workspace (members, workspace…) are only known once it is loaded:
  // deciding earlier would send a direct link or a reload of those pages back to "account".
  if (workspaces.isLoading) return null;
  if (!sections.some((s) => s.id === section && s.show))
    return <Navigate to="/settings/account" replace />;

  return (
    <div className="flex h-full flex-col md:flex-row">
      <aside className="shrink-0 border-b bg-sidebar p-3 md:w-60 md:border-b-0 md:border-r">
        <Link
          to={workspace ? `/w/${workspace.id}` : '/'}
          className="mb-4 flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-sidebar-hover"
        >
          <ArrowLeft className="size-4" />
          {t('common.back')}
        </Link>
        <p className="px-2 pb-2 text-xs font-medium text-muted-foreground">{t('settings.title')}</p>
        <nav className="flex gap-1 overflow-x-auto md:flex-col">
          {sections
            .filter((s) => s.show)
            .map((s) => (
              <NavLink
                key={s.id}
                to={`/settings/${s.id}${workspace ? `?ws=${workspace.id}` : ''}`}
                className={({ isActive }) =>
                  cn(
                    'whitespace-nowrap rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-hover',
                    isActive && 'bg-sidebar-hover font-medium',
                  )
                }
              >
                {s.label}
              </NavLink>
            ))}
        </nav>
      </aside>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl space-y-10 px-6 py-10">
          {section === 'account' && <AccountSection />}
          {section === 'security' && <SecuritySection />}
          {section === 'editor' && <EditorSection />}
          {section === 'shortcuts' && <ShortcutsSection />}
          {section === 'meetings' && <MeetingsSection />}
          {section === 'archived' && <ArchivedSection />}
          {section === 'workspace' && workspace && (
            <WorkspaceSection key={workspace.id} workspace={workspace} />
          )}
          {section === 'members' && workspace && <MembersSection workspace={workspace} />}
          {section === 'admin' && <AdminSection />}
          {section === 'ai' && <AiSettingsSection />}
          {section === 'connectors' && <ConnectorsSection />}
        </div>
      </div>
    </div>
  );
}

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

function AccountSection() {
  const { t, i18n } = useTranslation();
  const { user, setUser } = useAuth();
  const { preference } = useTheme();
  const [name, setName] = useState(user?.name ?? '');
  const save = useMutation({
    mutationFn: (body: Parameters<typeof api.me.update>[0]) => api.me.update(body),
    onSuccess: (u) => {
      setUser(u);
      toast.success(t('settings.saved'));
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const themes: { id: ThemePreference; label: string; icon: ReactNode }[] = [
    { id: 'system', label: t('settings.themeSystem'), icon: <Monitor /> },
    { id: 'light', label: t('settings.themeLight'), icon: <Sun /> },
    { id: 'dark', label: t('settings.themeDark'), icon: <Moon /> },
  ];

  return (
    <>
      <Card title={t('settings.profile')}>
        <form
          className="flex items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ name });
          }}
        >
          <div className="flex-1">
            <Field id="name" label={t('common.name')}>
              <Input id="name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          </div>
          <Button type="submit" variant="secondary" disabled={save.isPending || !name.trim()}>
            {t('common.save')}
          </Button>
        </form>
        <p className="mt-3 text-sm text-muted-foreground">
          {t('common.email')} : {user?.email}
        </p>
      </Card>
      <Card title={t('settings.appearance')}>
        <div className="space-y-4">
          <div>
            <p className="mb-2 text-[13px] font-medium text-muted-foreground">
              {t('settings.theme')}
            </p>
            <div className="flex gap-2">
              {themes.map((th) => (
                <Button
                  key={th.id}
                  variant={preference === th.id ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => save.mutate({ theme: th.id })}
                >
                  {th.icon}
                  {th.label}
                </Button>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-2 text-[13px] font-medium text-muted-foreground">
              {t('settings.language')}
            </p>
            <div className="flex gap-2">
              {(['fr', 'en'] as const).map((lng) => (
                <Button
                  key={lng}
                  variant={i18n.language === lng ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => save.mutate({ locale: lng })}
                >
                  {lng === 'fr' ? 'Français' : 'English'}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </Card>
    </>
  );
}

function SecuritySection() {
  const { t, i18n } = useTranslation();
  const { user, setUser } = useAuth();
  const qc = useQueryClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [pwError, setPwError] = useState<string | null>(null);
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api.me.sessions() });
  const revoke = useMutation({
    mutationFn: (id?: string) => (id ? api.me.revokeSession(id) : api.me.revokeOtherSessions()),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }),
  });

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwError(null);
    try {
      await api.me.changePassword({ currentPassword: current || undefined, newPassword: next });
      setCurrent('');
      setNext('');
      toast.success(t('settings.passwordChanged'));
      void qc.invalidateQueries({ queryKey: ['sessions'] });
    } catch (err) {
      setPwError(errorMessage(err));
    }
  };

  return (
    <>
      <Card title={t('settings.changePassword')}>
        <form onSubmit={changePassword} className="space-y-3">
          {user?.hasPassword && (
            <Field id="current" label={t('settings.currentPassword')}>
              <Input
                id="current"
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
              />
            </Field>
          )}
          <Field id="new" label={t('settings.newPassword')} hint={t('auth.passwordHint')}>
            <Input
              id="new"
              type="password"
              autoComplete="new-password"
              minLength={10}
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
          </Field>
          <FormError message={pwError} />
          <Button type="submit" variant="secondary" disabled={next.length < 10}>
            {t('common.save')}
          </Button>
        </form>
      </Card>

      <PasskeysCard />

      <TotpCard
        enabled={Boolean(user?.totpEnabled)}
        onChange={() => void api.me.get().then(setUser)}
      />

      <Card title={t('settings.sessions')} description={t('settings.sessionsHint')}>
        <ul className="divide-y">
          {sessions.data?.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-3">
              {s.deviceType === 'mcp' ? (
                <Sparkles className="size-5 text-primary" />
              ) : s.deviceType === 'web' ? (
                <Monitor className="size-5 text-muted-foreground" />
              ) : (
                <Smartphone className="size-5 text-muted-foreground" />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {s.deviceName}
                  {s.deviceType === 'mcp' && (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      {t('connectors.badge')}
                    </span>
                  )}
                  {s.current && (
                    <span className="ml-2 rounded bg-accent px-1.5 py-0.5 text-xs text-accent-foreground">
                      {t('settings.currentSession')}
                    </span>
                  )}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {s.ip} ·{' '}
                  {t('settings.lastActive', {
                    date: new Date(s.lastUsedAt).toLocaleString(i18n.language),
                  })}
                </p>
              </div>
              {!s.current && (
                <Button variant="ghost" size="sm" onClick={() => revoke.mutate(s.id)}>
                  {t('settings.revoke')}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {(sessions.data?.length ?? 0) > 1 && (
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => revoke.mutate(undefined)}
          >
            {t('settings.revokeOthers')}
          </Button>
        )}
      </Card>
    </>
  );
}

function PasskeysCard() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const passkeys = useQuery({ queryKey: ['passkeys'], queryFn: () => api.me.passkeys() });
  const refresh = () => qc.invalidateQueries({ queryKey: ['passkeys'] });
  const supported = passkeysAvailable();
  const { user } = useAuth();
  // The password is asked again before adding a way to sign in.
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState('');

  const add = async () => {
    const name = window.prompt(t('settings.passkeyNamePrompt'), deviceName());
    if (name === null) return;
    try {
      await registerPasskey(name.trim() || deviceName(), user?.hasPassword ? password : undefined);
      toast.success(t('settings.passkeyAdded'));
      setConfirming(false);
      setPassword('');
      void refresh();
    } catch (err) {
      if (!(err instanceof Error && err.name === 'NotAllowedError')) toast.error(errorMessage(err));
    }
  };
  const rename = async (id: string, current: string) => {
    const name = window.prompt(t('settings.passkeyNamePrompt'), current);
    if (!name?.trim()) return;
    await api.me
      .renamePasskey(id, name.trim())
      .catch((err: unknown) => toast.error(errorMessage(err)));
    void refresh();
  };
  const remove = async (id: string, name: string) => {
    if (!window.confirm(t('settings.passkeyDeleteConfirm', { name }))) return;
    await api.me.deletePasskey(id).catch((err: unknown) => toast.error(errorMessage(err)));
    void refresh();
  };

  return (
    <Card title={t('settings.passkeys')} description={t('settings.passkeysHint')}>
      <ul className="divide-y">
        {passkeys.data?.map((p) => (
          <li key={p.id} className="flex items-center gap-3 py-2.5">
            <KeyRound className="size-5 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">
                {p.name}
                {p.backedUp && (
                  <span className="ml-2 text-xs text-muted-foreground">
                    · {t('settings.passkeySynced')}
                  </span>
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {p.lastUsedAt
                  ? t('settings.lastActive', {
                      date: new Date(p.lastUsedAt).toLocaleString(i18n.language),
                    })
                  : t('settings.passkeyNeverUsed')}
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => void rename(p.id, p.name)}>
              {t('settings.rename')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void remove(p.id, p.name)}>
              {t('common.delete')}
            </Button>
          </li>
        ))}
      </ul>
      {!supported ? null : confirming ? (
        <form
          className="mt-2 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Field id="passkey-password" label={t('common.password')}>
            <Input
              id="passkey-password"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          <p className="text-xs text-muted-foreground">{t('settings.confirmPasswordHint')}</p>
          <Button type="submit" disabled={!password}>
            {t('common.continue')}
          </Button>
        </form>
      ) : (
        <Button
          variant="secondary"
          className="mt-2"
          onClick={() => (user?.hasPassword ? setConfirming(true) : void add())}
        >
          <KeyRound />
          {t('settings.passkeyAdd')}
        </Button>
      )}
      {supported ? null : (
        <p className="mt-2 text-sm text-muted-foreground">{t('settings.passkeyUnsupported')}</p>
      )}
    </Card>
  );
}

function TotpCard({ enabled, onChange }: { enabled: boolean; onChange: () => void }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setError(null);
    try {
      const res = await api.me.totpSetup(user?.hasPassword ? password : undefined);
      setPassword('');
      setSetup({
        secret: res.secret,
        qr: await QRCode.toDataURL(res.otpauthUrl, { margin: 1, width: 180 }),
      });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (enabled) {
        await api.me.totpDisable({ code, password: user?.hasPassword ? password : undefined });
      } else {
        const res = await api.me.totpEnable(code);
        setRecovery(res.recoveryCodes);
        setSetup(null);
      }
      setCode('');
      setPassword('');
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Card title={t('settings.totp')}>
      <p className="mb-3 text-sm">
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-xs',
            enabled
              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
              : 'bg-muted text-muted-foreground',
          )}
        >
          {enabled ? t('settings.totpEnabled') : t('settings.totpDisabled')}
        </span>
      </p>
      {recovery && <RecoveryCodesList codes={recovery} />}
      {enabled && !recovery && <RecoveryCodesManager onCodes={setRecovery} />}
      {!enabled && !setup && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          {user?.hasPassword && (
            <Field id="totp-setup-password" label={t('common.password')}>
              <Input
                id="totp-setup-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          )}
          <Button type="submit" variant="secondary" disabled={user?.hasPassword && !password}>
            {t('settings.totpEnable')}
          </Button>
        </form>
      )}
      {setup && (
        <div className="mb-4 flex flex-col gap-4 sm:flex-row">
          <img
            src={setup.qr}
            alt={t('settings.totpQr')}
            className="size-[180px] rounded-lg bg-white p-1"
          />
          <div className="space-y-2 text-sm">
            <p>{t('settings.totpScan')}</p>
            <p className="text-muted-foreground">{t('settings.totpManual')}</p>
            <code className="block break-all rounded bg-muted px-2 py-1 text-xs">
              {setup.secret}
            </code>
          </div>
        </div>
      )}
      {(setup || enabled) && (
        <form onSubmit={confirm} className="space-y-3">
          {enabled && user?.hasPassword && (
            <Field id="totp-password" label={t('common.password')}>
              <Input
                id="totp-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          )}
          <Field id="totp-code" label={t('auth.totpCode')}>
            <Input
              id="totp-code"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          <FormError message={error} />
          <Button
            type="submit"
            variant={enabled ? 'destructive' : 'default'}
            disabled={code.length < 6}
          >
            {enabled ? t('settings.totpDisable') : t('auth.verify')}
          </Button>
        </form>
      )}
      {!setup && !enabled && <FormError message={error} />}
    </Card>
  );
}

/** Recovery codes, shown once (generated at activation or on request). */
function RecoveryCodesList({ codes }: { codes: string[] }) {
  const { t } = useTranslation();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      toast.success(t('settings.recoveryCopied'));
    } catch {
      /* clipboard unavailable: the codes stay visible */
    }
  };
  return (
    <div className="mb-4 rounded-lg border bg-muted/50 p-4" data-testid="recovery-codes">
      <p className="text-sm font-medium">{t('settings.totpRecovery')}</p>
      <p className="mt-1 text-xs text-muted-foreground">{t('settings.totpRecoveryHint')}</p>
      <pre className="mt-3 grid grid-cols-2 gap-1 font-mono text-sm">
        {codes.map((c) => (
          <span key={c}>{c}</span>
        ))}
      </pre>
      <Button size="sm" variant="secondary" className="mt-3" onClick={() => void copy()}>
        {t('settings.recoveryCopy')}
      </Button>
    </div>
  );
}

/** How many recovery codes are left, and a new set on request (needs a code from the app). */
function RecoveryCodesManager({ onCodes }: { onCodes: (codes: string[]) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ['recovery-codes'],
    queryFn: () => api.me.recoveryCodesStatus(),
  });
  const [code, setCode] = useState('');
  const regenerate = useMutation({
    mutationFn: () => api.me.regenerateRecoveryCodes(code),
    onSuccess: (res) => {
      setCode('');
      onCodes(res.recoveryCodes);
      void qc.invalidateQueries({ queryKey: ['recovery-codes'] });
    },
  });
  return (
    <div className="mb-5 rounded-lg border p-4">
      <p className="text-sm font-medium">{t('settings.totpRecovery')}</p>
      {status.data && (
        <p className="mt-1 text-sm text-muted-foreground" data-testid="recovery-remaining">
          {t('settings.recoveryRemaining', { count: status.data.remaining })}
        </p>
      )}
      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          regenerate.mutate();
        }}
      >
        <Field id="recovery-code" label={t('settings.recoveryRegenerateHint')}>
          <Input
            id="recovery-code"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
        <Button
          type="submit"
          variant="secondary"
          disabled={code.trim().length < 6 || regenerate.isPending}
        >
          {t('settings.recoveryRegenerate')}
        </Button>
      </form>
      <FormError message={regenerate.error ? errorMessage(regenerate.error) : null} />
    </div>
  );
}

function MembersSection({ workspace }: { workspace: Workspace }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const members = useQuery({
    queryKey: ['members', workspace.id],
    queryFn: () => api.workspaces.members(workspace.id),
  });
  const invites = useQuery({
    queryKey: ['invites', workspace.id],
    queryFn: () => api.workspaces.invites(workspace.id),
  });
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin' | 'guest'>('member');
  const [link, setLink] = useState<string | null>(null);
  const invite = useMutation({
    mutationFn: () => api.workspaces.createInvite(workspace.id, { email, role }),
    onSuccess: (inv) => {
      setLink(inv.url ?? null);
      if (inv.emailSent) toast.success(t('settings.inviteEmailed', { email: inv.email }));
      setEmail('');
      void qc.invalidateQueries({ queryKey: ['invites', workspace.id] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.workspaces.removeMember(workspace.id, userId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['members', workspace.id] }),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const changeRole = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: 'admin' | 'member' | 'guest' }) =>
      api.workspaces.updateMember(workspace.id, userId, role),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['members', workspace.id] }),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const revokeInvite = useMutation({
    mutationFn: (id: string) => api.workspaces.revokeInvite(workspace.id, id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['invites', workspace.id] }),
  });

  return (
    <Card title={`${t('settings.members')} · ${workspace.name}`}>
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          invite.mutate();
        }}
      >
        <Input
          type="email"
          required
          placeholder={t('common.email')}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-label={t('common.email')}
        />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as typeof role)}
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          aria-label={t('common.role')}
        >
          {(['member', 'admin', 'guest'] as const).map((r) => (
            <option key={r} value={r}>
              {t(`roles.${r}`)}
            </option>
          ))}
        </select>
        <Button type="submit" disabled={invite.isPending}>
          {t('settings.inviteMember')}
        </Button>
      </form>
      {link && (
        <div className="mt-3 rounded-lg border bg-muted/50 p-3 text-sm">
          <p className="text-muted-foreground">{t('settings.inviteLink')}</p>
          <div className="mt-2 flex items-center gap-2">
            <code
              className="min-w-0 flex-1 truncate rounded bg-background px-2 py-1 text-xs"
              data-testid="invite-link"
            >
              {link}
            </code>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void navigator.clipboard
                  .writeText(link)
                  .then(() => toast.success(t('common.copied')))
              }
            >
              {t('common.copy')}
            </Button>
          </div>
        </div>
      )}
      <ul className="mt-4 divide-y">
        {members.data?.map((m) => (
          <li key={m.userId} className="flex items-center gap-3 py-2.5">
            <div className="flex size-8 items-center justify-center rounded-full bg-accent text-sm font-medium text-accent-foreground">
              {m.name.charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{m.name}</p>
              <p className="truncate text-xs text-muted-foreground">{m.email}</p>
            </div>
            {m.role === 'owner' ? (
              <span className="text-xs text-muted-foreground">{t('roles.owner')}</span>
            ) : (
              <>
                <select
                  aria-label={t('settings.memberRole', { name: m.name })}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                  value={m.role}
                  disabled={changeRole.isPending}
                  onChange={(e) =>
                    changeRole.mutate({
                      userId: m.userId,
                      role: e.target.value as 'admin' | 'member' | 'guest',
                    })
                  }
                >
                  {(['admin', 'member', 'guest'] as const).map((r) => (
                    <option key={r} value={r}>
                      {t(`roles.${r}`)}
                    </option>
                  ))}
                </select>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    window.confirm(t('settings.removeMemberConfirm', { name: m.name })) &&
                    remove.mutate(m.userId)
                  }
                >
                  {t('settings.removeMember')}
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
      {(invites.data?.length ?? 0) > 0 && (
        <>
          <p className="mt-6 text-[13px] font-medium text-muted-foreground">
            {t('settings.pendingInvites')}
          </p>
          <ul className="mt-2 divide-y">
            {invites.data!.map((i) => (
              <li key={i.id} className="flex items-center gap-3 py-2 text-sm">
                <span className="flex-1 truncate">{i.email}</span>
                <span className="text-xs text-muted-foreground">{t(`roles.${i.role}`)}</span>
                <Button variant="ghost" size="sm" onClick={() => revokeInvite.mutate(i.id)}>
                  {t('common.delete')}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

function AdminSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { user } = useAuth();
  const settings = useQuery({ queryKey: ['admin-settings'], queryFn: () => api.admin.settings() });
  const users = useQuery({ queryKey: ['admin-users'], queryFn: () => api.admin.users() });
  const updateSettings = useMutation({
    mutationFn: api.admin.updateSettings,
    onSuccess: (s) => {
      qc.setQueryData(['admin-settings'], s);
      toast.success(t('settings.saved'));
    },
  });
  const updateUser = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Parameters<typeof api.admin.updateUser>[1] }) =>
      api.admin.updateUser(id, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-users'] }),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const resetTwoFactor = useMutation({
    mutationFn: (id: string) => api.admin.resetUserTwoFactor(id),
    onSuccess: () => {
      toast.success(t('settings.reset2faDone'));
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <>
      <Card title={t('settings.registration')}>
        <div className="flex gap-2">
          {(['invite', 'open'] as const).map((mode) => (
            <Button
              key={mode}
              size="sm"
              variant={settings.data?.registrationMode === mode ? 'default' : 'outline'}
              onClick={() => updateSettings.mutate({ registrationMode: mode })}
            >
              {mode === 'invite'
                ? t('settings.registrationInvite')
                : t('settings.registrationOpen')}
            </Button>
          ))}
        </div>
        {/* Served only when the server was started with SWAGGER_ENABLED=true. */}
        {settings.data?.apiDocs && (
          <a
            href="/api/docs"
            target="_blank"
            rel="noreferrer"
            className="mt-4 inline-block text-sm text-primary underline-offset-4 hover:underline"
          >
            {t('settings.apiDocs')} ↗
          </a>
        )}
      </Card>
      <MailCard />
      <Card title={t('settings.users')}>
        <ul className="divide-y">
          {users.data?.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {u.name}
                  {u.instanceRole === 'admin' && (
                    <span className="ml-2 text-xs text-primary">admin</span>
                  )}
                  {u.disabled && (
                    <span className="ml-2 text-xs text-destructive">{t('settings.disabled')}</span>
                  )}
                  {u.totpEnabled && <span className="ml-2 text-xs text-muted-foreground">2FA</span>}
                </p>
                <p className="truncate text-xs text-muted-foreground">{u.email}</p>
              </div>
              {u.id !== user?.id && (
                <>
                  {u.totpEnabled && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        if (window.confirm(t('settings.reset2faConfirm', { name: u.name })))
                          resetTwoFactor.mutate(u.id);
                      }}
                    >
                      {t('settings.reset2fa')}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      updateUser.mutate({
                        id: u.id,
                        body: { instanceRole: u.instanceRole === 'admin' ? 'member' : 'admin' },
                      })
                    }
                  >
                    {u.instanceRole === 'admin'
                      ? t('settings.makeMember')
                      : t('settings.makeAdmin')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => updateUser.mutate({ id: u.id, body: { disabled: !u.disabled } })}
                  >
                    {u.disabled ? t('settings.enable') : t('settings.disable')}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

function MailCard() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const status = useQuery({ queryKey: ['admin-mail'], queryFn: () => api.admin.mailStatus() });
  const test = useMutation({
    mutationFn: () => api.admin.sendTestMail(),
    onSuccess: () => toast.success(t('settings.mailTestSent', { to: user?.email ?? '' })),
    onError: (err) => toast.error(errorMessage(err)),
  });
  if (!status.data) return null;
  return (
    <Card title={t('settings.mail')}>
      <p className="text-sm text-muted-foreground">
        {status.data.enabled
          ? t('settings.mailEnabled', { host: status.data.host, from: status.data.from })
          : t('settings.mailDisabled')}
      </p>
      {status.data.enabled && (
        <Button
          variant="secondary"
          size="sm"
          className="mt-3"
          onClick={() => test.mutate()}
          disabled={test.isPending}
        >
          {t('settings.mailTest')}
        </Button>
      )}
    </Card>
  );
}

function WorkspaceSection({ workspace }: { workspace: Workspace }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(workspace.name);
  const [icon, setIcon] = useState(workspace.icon ?? '');
  const canManage = workspace.role === 'owner' || workspace.role === 'admin';
  const [exporting, setExporting] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['workspaces'] });

  const save = useMutation({
    mutationFn: () =>
      api.workspaces.update(workspace.id, { name: name.trim(), icon: icon.trim() || null }),
    onSuccess: () => {
      toast.success(t('settings.saved'));
      void refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.workspaces.remove(workspace.id),
    onSuccess: async () => {
      toast.success(t('workspace.deleted'));
      await refresh();
      void navigate('/');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const leave = useMutation({
    mutationFn: () => api.workspaces.removeMember(workspace.id, user!.id),
    onSuccess: async () => {
      toast.success(t('workspace.left'));
      await refresh();
      void navigate('/');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <>
      <Card title={t('workspace.section')}>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="w-24">
            <Field id="ws-icon" label={t('workspace.icon')}>
              <Input
                id="ws-icon"
                maxLength={8}
                value={icon}
                disabled={!canManage}
                onChange={(e) => setIcon(e.target.value)}
              />
            </Field>
          </div>
          <div className="min-w-48 flex-1">
            <Field id="ws-name" label={t('workspace.name')}>
              <Input
                id="ws-name"
                required
                maxLength={100}
                value={name}
                disabled={!canManage}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
          </div>
          {canManage && (
            <Button type="submit" variant="secondary" disabled={!name.trim() || save.isPending}>
              {t('workspace.rename')}
            </Button>
          )}
        </form>
      </Card>
      <StorageCard workspace={workspace} />
      <Card title={t('exporter.title')}>
        <Button variant="secondary" onClick={() => setExporting(true)}>
          <FileDown />
          {t('exporter.workspace')}
        </Button>
        <ExportDialog
          open={exporting}
          onOpenChange={setExporting}
          withSubpagesOption={false}
          start={() => api.jobs.exportWorkspace(workspace.id)}
        />
      </Card>
      <Card title={t('workspace.dangerZone')}>
        <div className="flex flex-wrap gap-2">
          <ArchiveButton workspace={workspace} />
          {workspace.role === 'owner' ? (
            <Button
              variant="destructive"
              onClick={() => {
                const typed = window.prompt(t('workspace.deleteConfirm', { name: workspace.name }));
                if (typed === workspace.name) remove.mutate();
              }}
            >
              {t('workspace.delete')}
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                if (window.confirm(t('workspace.leaveConfirm', { name: workspace.name })))
                  leave.mutate();
              }}
            >
              {t('workspace.leave')}
            </Button>
          )}
        </div>
      </Card>
    </>
  );
}
