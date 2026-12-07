import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useSearchParams } from 'react-router';
import { AuthLayout, FormError } from '@/components/auth-layout';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function RegisterPage() {
  const { t } = useTranslation();
  const auth = useAuth();
  const [params] = useSearchParams();
  const inviteToken = params.get('invite') ?? undefined;
  const [name, setName] = useState('');
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const config = useQuery({ queryKey: ['auth-config'], queryFn: () => api.auth.config() });
  // Preview fetched before sign-up: once registered, the invitation is consumed.
  const invite = useQuery({
    queryKey: ['invite-preview', inviteToken],
    queryFn: () => api.invites.preview(inviteToken!),
    enabled: Boolean(inviteToken),
    retry: false,
    staleTime: Infinity,
  });

  if (auth.status === 'authenticated') {
    const target = invite.data
      ? invite.data.pageId
        ? `/w/${invite.data.workspaceId}/p/${invite.data.pageId}`
        : `/w/${invite.data.workspaceId}`
      : '/';
    return <Navigate to={target} replace />;
  }
  if (!config.data) return null;

  const setup = config.data.needsSetup;
  const closed = !setup && !inviteToken && config.data.registrationMode === 'invite';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      await auth.register({ name, email, password, inviteToken });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout
      title={setup ? t('auth.setupTitle') : t('auth.registerTitle')}
      subtitle={setup ? t('auth.setupSubtitle') : t('auth.registerSubtitle')}
    >
      {closed ? (
        <p className="rounded-md bg-muted p-4 text-center text-sm text-muted-foreground">
          {t('auth.inviteOnly')}
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Field id="name" label={t('common.name')}>
            <Input
              id="name"
              autoComplete="name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field id="email" label={t('common.email')}>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              required
              readOnly={Boolean(inviteToken && params.get('email'))}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Field id="password" label={t('common.password')} hint={t('auth.passwordHint')}>
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          <FormError message={error} />
          <Button type="submit" className="w-full" disabled={pending}>
            {t('auth.createAccount')}
          </Button>
        </form>
      )}
      {!setup && (
        <p className="mt-6 text-center text-sm text-muted-foreground">
          {t('auth.haveAccount')}{' '}
          <Link
            to="/login"
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            {t('auth.login')}
          </Link>
        </p>
      )}
    </AuthLayout>
  );
}
