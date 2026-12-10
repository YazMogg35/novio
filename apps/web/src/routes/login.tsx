import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router';
import { AuthLayout, FormError } from '@/components/auth-layout';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { passkeysAvailable } from '@/lib/passkeys';
import { KeyRound } from 'lucide-react';

export function LoginPage() {
  const { t } = useTranslation();
  const auth = useAuth();
  const location = useLocation();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const oidcError = params.get('error');
  const [error, setError] = useState<string | null>(
    // Known codes only: the text of the address is never shown as a message.
    oidcError
      ? t(`auth.errors.${/^[a-z_]{1,40}$/.test(oidcError) ? oidcError : 'unknown'}`, {
          defaultValue: t('auth.errors.unknown'),
        })
      : null,
  );
  const config = useQuery({ queryKey: ['auth-config'], queryFn: () => api.auth.config() });

  const from = (location.state as { from?: string } | null)?.from ?? '/';
  if (auth.status === 'authenticated') return <Navigate to={from} replace />;
  if (config.data?.needsSetup) return <Navigate to="/register" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      if (mfaToken) await auth.loginTotp(mfaToken, code);
      else {
        const res = await auth.login(email, password);
        if ('mfaRequired' in res) setMfaToken(res.mfaToken);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  if (mfaToken) {
    return (
      <AuthLayout title={t('auth.totpTitle')} subtitle={t('auth.totpSubtitle')}>
        <form onSubmit={submit} className="space-y-4">
          <Field id="code" label={t('auth.totpOrRecovery')}>
            <Input
              id="code"
              autoFocus
              autoComplete="one-time-code"
              inputMode="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          <FormError message={error} />
          <Button type="submit" className="w-full" disabled={pending || code.length < 6}>
            {t('auth.verify')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            onClick={() => setMfaToken(null)}
          >
            {t('common.back')}
          </Button>
        </form>
      </AuthLayout>
    );
  }

  const passkey = async () => {
    setError(null);
    try {
      await auth.loginPasskey();
    } catch (err) {
      setError(
        err instanceof Error && err.name === 'NotAllowedError'
          ? t('auth.passkeyFailed')
          : errorMessage(err),
      );
    }
  };
  const showPasskey = passkeysAvailable();

  return (
    <AuthLayout title={t('auth.loginTitle')} subtitle={t('auth.loginSubtitle')}>
      {(config.data?.oidc.enabled || showPasskey) && (
        <>
          <div className="space-y-2">
            {showPasskey && (
              <Button variant="secondary" className="w-full" onClick={() => void passkey()}>
                <KeyRound />
                {t('auth.passkeyLogin')}
              </Button>
            )}
            {config.data?.oidc.enabled && (
              <Button asChild variant="secondary" className="w-full">
                <a href={api.auth.oidcStartUrl()}>
                  {t('auth.loginWith', { name: config.data.oidc.name })}
                </a>
              </Button>
            )}
          </div>
          <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
            <div className="h-px flex-1 bg-border" />
            {t('auth.or')}
            <div className="h-px flex-1 bg-border" />
          </div>
        </>
      )}
      <form onSubmit={submit} className="space-y-4">
        <Field id="email" label={t('common.email')}>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field id="password" label={t('common.password')}>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <FormError message={error} />
        <Button type="submit" className="w-full" disabled={pending}>
          {t('auth.login')}
        </Button>
        {config.data?.mail && (
          <p className="text-center text-sm">
            <Link
              to="/forgot-password"
              className="text-muted-foreground underline-offset-4 hover:underline"
            >
              {t('auth.forgot')}
            </Link>
          </p>
        )}
      </form>
      {config.data?.registrationMode === 'open' && (
        <p className="mt-6 text-center text-sm text-muted-foreground">
          {t('auth.noAccount')}{' '}
          <Link
            to="/register"
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            {t('auth.createAccount')}
          </Link>
        </p>
      )}
    </AuthLayout>
  );
}
