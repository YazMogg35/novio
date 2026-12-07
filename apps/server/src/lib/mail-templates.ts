import { MAIL_LOGO_CID, type MailMessage } from './mail';

type Lang = 'fr' | 'en';
export const mailLang = (locale: string | null | undefined): Lang =>
  locale === 'en' ? 'en' : 'fr';

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

interface Content {
  subject: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  footer?: string;
}

export type SecurityEvent =
  'password' | 'totp_enabled' | 'totp_disabled' | 'recovery_codes' | 'passkey_added';

function render(to: string, c: Content): MailMessage {
  const text = [
    ...c.paragraphs,
    ...(c.action ? [`${c.action.label} : ${c.action.url}`] : []),
    ...(c.footer ? ['', c.footer] : []),
    '',
    '— Novio',
  ].join('\n\n');
  const button = c.action
    ? `<p style="margin:28px 0"><a href="${escape(c.action.url)}" style="background:#6b46ff;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;display:inline-block">${escape(c.action.label)}</a></p>
       <p style="font-size:12px;color:#787774;word-break:break-all">${escape(c.action.url)}</p>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;background:#f7f7f5;font-family:-apple-system,'Segoe UI',Roboto,sans-serif;color:#37352f">
  <div style="max-width:520px;margin:0 auto;padding:32px 16px">
    <img src="cid:${MAIL_LOGO_CID}" alt="Novio" height="32" style="margin-bottom:24px">
    <div style="background:#fff;border:1px solid #e9e9e7;border-radius:12px;padding:28px">
      <h1 style="font-size:20px;margin:0 0 16px">${escape(c.subject)}</h1>
      ${c.paragraphs.map((p) => `<p style="line-height:1.55;margin:0 0 12px">${escape(p)}</p>`).join('')}
      ${button}
      ${c.footer ? `<p style="font-size:13px;color:#787774;margin-top:20px">${escape(c.footer)}</p>` : ''}
    </div>
  </div></body></html>`;
  return { to, subject: c.subject, text, html };
}

export const mailTemplates = {
  invite(
    lang: Lang,
    to: string,
    publicUrl: string,
    v: { inviter: string; workspace: string; url: string },
  ) {
    return render(
      to,
      lang === 'en'
        ? {
            subject: `${v.inviter} invited you to “${v.workspace}”`,
            paragraphs: [
              `${v.inviter} invited you to join the “${v.workspace}” workspace on Novio.`,
            ],
            action: { label: 'Accept the invitation', url: v.url },
            footer:
              'This link is valid for 7 days. If you were not expecting it, ignore this e-mail.',
          }
        : {
            subject: `${v.inviter} vous invite dans « ${v.workspace} »`,
            paragraphs: [
              `${v.inviter} vous invite à rejoindre l'espace de travail « ${v.workspace} » sur Novio.`,
            ],
            action: { label: "Accepter l'invitation", url: v.url },
            footer:
              "Ce lien est valable 7 jours. Si vous n'attendiez pas cette invitation, ignorez cet e-mail.",
          },
    );
  },

  passwordReset(lang: Lang, to: string, publicUrl: string, v: { name: string; url: string }) {
    return render(
      to,
      lang === 'en'
        ? {
            subject: 'Reset your Novio password',
            paragraphs: [
              `Hello ${v.name},`,
              'Someone asked to reset the password of your Novio account.',
            ],
            action: { label: 'Choose a new password', url: v.url },
            footer:
              'This link expires in 1 hour. If you did not ask for it, you can ignore this e-mail.',
          }
        : {
            subject: 'Réinitialisation de votre mot de passe Novio',
            paragraphs: [
              `Bonjour ${v.name},`,
              'Une réinitialisation du mot de passe de votre compte Novio a été demandée.',
            ],
            action: { label: 'Choisir un nouveau mot de passe', url: v.url },
            footer:
              "Ce lien expire dans 1 heure. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.",
          },
    );
  },

  securityAlert(
    lang: Lang,
    to: string,
    publicUrl: string,
    v: { name: string; event: SecurityEvent; detail?: string },
  ) {
    const events = {
      fr: {
        password: 'Le mot de passe de votre compte a été modifié.',
        totp_disabled: 'La double authentification (TOTP) a été désactivée sur votre compte.',
        totp_enabled: 'La double authentification (TOTP) a été activée sur votre compte.',
        recovery_codes:
          'De nouveaux codes de secours ont été générés pour votre compte : les anciens ne fonctionnent plus.',
        passkey_added: `Une nouvelle clé d'accès a été ajoutée à votre compte${v.detail ? ` (« ${v.detail} »)` : ''}.`,
      },
      en: {
        password: 'Your account password was changed.',
        totp_disabled: 'Two-factor authentication (TOTP) was disabled on your account.',
        totp_enabled: 'Two-factor authentication (TOTP) was enabled on your account.',
        recovery_codes:
          'New recovery codes were generated for your account: the previous ones no longer work.',
        passkey_added: `A new passkey was added to your account${v.detail ? ` (“${v.detail}”)` : ''}.`,
      },
    };
    return render(
      to,
      lang === 'en'
        ? {
            subject: 'Security alert on your Novio account',
            paragraphs: [`Hello ${v.name},`, events.en[v.event]],
            action: { label: 'Review my security settings', url: `${publicUrl}/settings/security` },
            footer:
              'If this was not you, change your password and log out your other devices right away.',
          }
        : {
            subject: 'Alerte de sécurité sur votre compte Novio',
            paragraphs: [`Bonjour ${v.name},`, events.fr[v.event]],
            action: {
              label: 'Vérifier mes paramètres de sécurité',
              url: `${publicUrl}/settings/security`,
            },
            footer:
              "Si ce n'était pas vous, changez votre mot de passe et déconnectez vos autres appareils immédiatement.",
          },
    );
  },

  mention(
    lang: Lang,
    to: string,
    publicUrl: string,
    v: { actor: string; page: string; url: string },
  ) {
    return render(
      to,
      lang === 'en'
        ? {
            subject: `${v.actor} mentioned you in “${v.page}”`,
            paragraphs: [`${v.actor} mentioned you in the page “${v.page}”.`],
            action: { label: 'Open the page', url: v.url },
          }
        : {
            subject: `${v.actor} vous a mentionné dans « ${v.page} »`,
            paragraphs: [`${v.actor} vous a mentionné dans la page « ${v.page} ».`],
            action: { label: 'Ouvrir la page', url: v.url },
          },
    );
  },

  pageShared(
    lang: Lang,
    to: string,
    publicUrl: string,
    v: { actor: string; page: string; url: string; edit: boolean },
  ) {
    return render(
      to,
      lang === 'en'
        ? {
            subject: `${v.actor} shared “${v.page}” with you`,
            paragraphs: [
              `${v.actor} gave you ${v.edit ? 'edit' : 'read'} access to the page “${v.page}”.`,
            ],
            action: { label: 'Open the page', url: v.url },
          }
        : {
            subject: `${v.actor} a partagé « ${v.page} » avec vous`,
            paragraphs: [
              `${v.actor} vous a donné accès en ${v.edit ? 'modification' : 'lecture'} à la page « ${v.page} ».`,
            ],
            action: { label: 'Ouvrir la page', url: v.url },
          },
    );
  },

  test(to: string) {
    return render(to, {
      subject: 'Novio : e-mail de test',
      paragraphs: ['La configuration SMTP de votre instance Novio fonctionne. 🎉'],
    });
  },
};
