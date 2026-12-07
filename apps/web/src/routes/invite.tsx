import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { AuthLayout, FormError } from '@/components/auth-layout';
import { Button } from '@/components/ui/button';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function InvitePage() {
  const { t } = useTranslation();
  const { token = '' } = useParams();
  const auth = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const preview = useQuery({
    queryKey: ['invite', token],
    queryFn: () => api.invites.preview(token),
    retry: false,
  });
  const accept = useMutation({
    mutationFn: () => api.invites.accept(token),
    onSuccess: async (ws) => {
      await queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      void navigate(`/w/${ws.id}`);
    },
  });

  if (preview.isLoading) return null;
  if (!preview.data) {
    return (
      <AuthLayout title={t('auth.inviteTitle')}>
        <p className="text-center text-sm text-muted-foreground">{t('auth.inviteInvalid')}</p>
      </AuthLayout>
    );
  }
  const invite = preview.data;
  const mismatch = auth.user && auth.user.email.toLowerCase() !== invite.email.toLowerCase();

  return (
    <AuthLayout
      title={t('auth.inviteTitle')}
      subtitle={t('auth.inviteText', {
        workspace: invite.workspaceName,
        role: t(`roles.${invite.role}`),
      })}
    >
      {auth.status === 'authenticated' ? (
        mismatch ? (
          <p className="text-center text-sm text-muted-foreground">
            {t('auth.inviteOtherEmail', { email: invite.email })}
          </p>
        ) : (
          <div className="space-y-3">
            <FormError message={accept.error ? errorMessage(accept.error) : null} />
            <Button className="w-full" onClick={() => accept.mutate()} disabled={accept.isPending}>
              {t('auth.inviteAccept')}
            </Button>
          </div>
        )
      ) : (
        <div className="space-y-3">
          <Button asChild className="w-full">
            <Link
              to={`/register?invite=${encodeURIComponent(token)}&email=${encodeURIComponent(invite.email)}`}
            >
              {t('auth.inviteRegister')}
            </Link>
          </Button>
          <Button asChild variant="ghost" className="w-full">
            <Link to="/login" state={{ from: `/invite/${token}` }}>
              {t('auth.haveAccount')} {t('auth.login')}
            </Link>
          </Button>
        </div>
      )}
    </AuthLayout>
  );
}
