import { useQuery } from '@tanstack/react-query';
import { Check, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { AuthLayout, FormError } from '@/components/auth-layout';
import { Button } from '@/components/ui/button';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/**
 * OAuth consent of the MCP connector (`/oauth/authorize?client_id=…&redirect_uri=…`): an AI
 * assistant asks to reach the user's notes; the answer sends the browser back to the assistant.
 */
export function OAuthConsentPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [params] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const clientId = params.get('client_id') ?? '';
  const redirectUri = params.get('redirect_uri') ?? '';
  const challenge = params.get('code_challenge') ?? '';
  const valid =
    params.get('response_type') === 'code' &&
    params.get('code_challenge_method') === 'S256' &&
    /^[0-9a-f-]{36}$/i.test(clientId) &&
    challenge.length >= 43;
  const client = useQuery({
    queryKey: ['oauth-client', clientId],
    queryFn: () => api.oauth.client(clientId),
    enabled: valid,
    retry: false,
  });
  const knownRedirect = client.data?.redirectUris.includes(redirectUri) ?? false;

  const answer = async (approve: boolean) => {
    setPending(true);
    setError(null);
    try {
      const { redirect } = await api.oauth.authorize({
        clientId,
        redirectUri,
        codeChallenge: challenge,
        codeChallengeMethod: 'S256',
        state: params.get('state') ?? undefined,
        approve,
      });
      window.location.assign(redirect);
    } catch (err) {
      setError(errorMessage(err));
      setPending(false);
    }
  };

  if (!valid || client.isError || (client.data && !knownRedirect)) {
    return (
      <AuthLayout title={t('oauth.invalidTitle')}>
        <p className="text-center text-sm text-muted-foreground">{t('oauth.invalid')}</p>
      </AuthLayout>
    );
  }
  if (!client.data) return null;
  const name = client.data.name;
  return (
    <AuthLayout title={t('oauth.title', { name })} subtitle={t('oauth.subtitle')}>
      <div className="space-y-5">
        <div className="flex items-center gap-3 rounded-lg border p-3">
          <span className="flex size-9 items-center justify-center rounded-lg bg-muted">
            <Sparkles className="size-5 text-primary" />
          </span>
          <div className="min-w-0 text-sm">
            <p className="font-medium">{name}</p>
            <p className="truncate text-xs text-muted-foreground">{new URL(redirectUri).host}</p>
          </div>
        </div>
        <div>
          <p className="text-sm font-medium">{t('oauth.canDo', { name })}</p>
          <ul className="mt-2 space-y-1.5 text-sm text-muted-foreground">
            {(['read', 'write', 'journal', 'databases'] as const).map((k) => (
              <li key={k} className="flex gap-2">
                <Check className="mt-0.5 size-4 shrink-0 text-primary" />
                {t(`oauth.scope.${k}`)}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">
            {t('oauth.account', { email: user?.email ?? '' })}
          </p>
        </div>
        <FormError message={error} />
        <div className="flex gap-2">
          <Button
            variant="secondary"
            className="flex-1"
            disabled={pending}
            onClick={() => void answer(false)}
          >
            {t('oauth.deny')}
          </Button>
          <Button className="flex-1" disabled={pending} onClick={() => void answer(true)}>
            {t('oauth.allow')}
          </Button>
        </div>
        <p className="text-center text-xs text-muted-foreground">{t('oauth.revokeHint')}</p>
      </div>
    </AuthLayout>
  );
}
