import type { EmailProvider, EmailSettingsOf } from '@vitthas/contracts'

/** The services that only need a key */
export type KeyProvider = Exclude<EmailProvider, 'smtp' | 'custom'>

type Provider<P extends EmailProvider> = {
  label: string
  /** What the form starts with */
  initial: EmailSettingsOf<P>
}

type KeyedProvider<P extends EmailProvider> = Provider<P> & {
  /** What the service calls its key */
  keyLabel: string
  /** Page for creating a key */
  keyPage: string
}

/** The names most services use. The rest is up to the person who fills in the form. */
const BODY = `{
  "from": "{{from}}",
  "to": "{{to}}",
  "subject": "{{subject}}",
  "text": "{{text}}",
  "html": "{{html}}"
}`

/** In the order they are offered */
export const EMAIL_PROVIDERS: {
  [P in EmailProvider]: P extends KeyProvider ? KeyedProvider<P> : Provider<P>
} = {
  resend: {
    label: 'Resend',
    keyLabel: 'API key',
    keyPage: 'https://resend.com/api-keys',
    initial: { provider: 'resend', apiKey: '', from: '' },
  },
  nightmail: {
    label: 'Nightmail',
    keyLabel: 'API key',
    // Its documentation has no address for the page with the keys, only for the dashboard that leads to it
    keyPage: 'https://nightmail.dev/overview',
    initial: { provider: 'nightmail', apiKey: '', from: '' },
  },
  sendgrid: {
    label: 'SendGrid',
    keyLabel: 'API key',
    keyPage: 'https://app.sendgrid.com/settings/api_keys',
    initial: { provider: 'sendgrid', apiKey: '', from: '' },
  },
  mailgun: {
    label: 'Mailgun',
    keyLabel: 'API key',
    keyPage: 'https://app.mailgun.com/settings/api_security',
    initial: { provider: 'mailgun', apiKey: '', domain: '', region: 'us', from: '' },
  },
  postmark: {
    label: 'Postmark',
    keyLabel: 'Server API token',
    keyPage: 'https://account.postmarkapp.com/servers',
    initial: { provider: 'postmark', apiKey: '', from: '' },
  },
  brevo: {
    label: 'Brevo',
    keyLabel: 'API key',
    keyPage: 'https://app.brevo.com/settings/keys/api',
    initial: { provider: 'brevo', apiKey: '', from: '' },
  },
  smtp: {
    label: 'SMTP server',
    initial: { provider: 'smtp', host: '', port: 587, username: '', password: '', from: '' },
  },
  custom: {
    label: 'Another HTTP API',
    initial: {
      provider: 'custom',
      url: '',
      headers: [{ name: 'Authorization', value: '' }],
      body: BODY,
      from: '',
    },
  },
}
