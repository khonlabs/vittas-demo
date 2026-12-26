import type { EmailProvider, EmailSettings, EmailSettingsOf } from '@vitthas/contracts'

export type KeyProvider = Extract<EmailSettings, { apiKey: string }>['provider']

/** In the order they are offered */
export const EMAIL_PROVIDERS: Record<EmailProvider, string> = {
  resend: 'Resend',
  sendgrid: 'SendGrid',
  mailgun: 'Mailgun',
  postmark: 'Postmark',
  brevo: 'Brevo',
  smtp: 'SMTP server',
  custom: 'Another HTTP API',
}

/** What each service calls its key, and the page for creating one */
export const EMAIL_KEYS: Record<KeyProvider, { label: string; page: string }> = {
  resend: { label: 'API key', page: 'https://resend.com/api-keys' },
  sendgrid: { label: 'API key', page: 'https://app.sendgrid.com/settings/api_keys' },
  mailgun: { label: 'API key', page: 'https://app.mailgun.com/settings/api_security' },
  postmark: { label: 'Server API token', page: 'https://account.postmarkapp.com/servers' },
  brevo: { label: 'API key', page: 'https://app.brevo.com/settings/keys/api' },
}

/** The names most services use. The rest is up to the person who fills in the form. */
const BODY = `{
  "from": "{{from}}",
  "to": "{{to}}",
  "subject": "{{subject}}",
  "text": "{{text}}",
  "html": "{{html}}"
}`

/** What the form starts with */
export const EMPTY_EMAIL_SETTINGS: { [P in EmailProvider]: EmailSettingsOf<P> } = {
  resend: { provider: 'resend', apiKey: '', from: '' },
  sendgrid: { provider: 'sendgrid', apiKey: '', from: '' },
  mailgun: { provider: 'mailgun', apiKey: '', domain: '', region: 'us', from: '' },
  postmark: { provider: 'postmark', apiKey: '', from: '' },
  brevo: { provider: 'brevo', apiKey: '', from: '' },
  smtp: { provider: 'smtp', host: '', port: 587, username: '', password: '', from: '' },
  custom: {
    provider: 'custom',
    url: '',
    headers: [{ name: 'Authorization', value: '' }],
    body: BODY,
    from: '',
  },
}
