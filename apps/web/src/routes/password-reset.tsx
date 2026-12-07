import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { AuthLayout, FormError } from '@/components/auth-layout';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { api, errorMessage } from '@/lib/api';

function BackToLogin() {
  const { t } = useTranslation();
  return (
    <p className="mt-6 text-center text-sm">
      <Link to="/login" className="text-muted-foreground underline-offset-4 hover:underline">
        {t('auth.backToLogin')}
      </Link>
    </p>
  );
}

export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api.auth.forgotPassword(email);
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout
      title={t('auth.forgotTitle')}
      subtitle={sent ? undefined : t('auth.forgotSubtitle')}
    >
      {sent ? (
        <p role="status" className="rounded-md bg-muted p-4 text-center text-sm">
          {t('auth.forgotSent')}
        </p>
      ) : (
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
          <FormError message={error} />
          <Button type="submit" className="w-full" disabled={pending}>
            {t('auth.forgotSend')}
          </Button>
        </form>
      )}
      <BackToLogin />
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api.auth.resetPassword(token, password);
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout title={t('auth.resetTitle')} subtitle={done ? undefined : t('auth.resetSubtitle')}>
      {done ? (
        <p role="status" className="rounded-md bg-muted p-4 text-center text-sm">
          {t('auth.resetDone')}
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Field id="password" label={t('settings.newPassword')} hint={t('auth.passwordHint')}>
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
          <Button type="submit" className="w-full" disabled={pending || !token}>
            {t('common.save')}
          </Button>
        </form>
      )}
      <BackToLogin />
    </AuthLayout>
  );
}
