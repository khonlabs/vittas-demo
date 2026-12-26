import { createHash } from 'node:crypto'
import {
  type EmailProvider,
  type EmailSettings,
  type EmailSettingsOf,
  fillEmailBody,
} from '@vitthas/contracts'
import { DeliveryError, post } from './post'
import { sendBySmtp } from './smtp'

const NAME = 'Vitthas'

/** `id` stays the same on every retry */
type Message = { to: string; id: string; subject: string; text: string; html: string }
export type Email = Message & { from: { name: string; address: string }; messageId: string }

/** Header names are in lowercase, so one from the settings replaces ours. A body other than a form is sent as JSON. */
type EmailRequest = { url: string; headers: Record<string, string>; body: unknown }

/**
 * The same for every retry, so a service that already has the email drops it.
 * Services refuse a known key with another body, so correcting the sender or recipient gives a new key.
 */
const retryKey = (id: string, body: unknown) =>
  createHash('sha256').update(id).update(JSON.stringify(body)).digest('hex')

type HttpProvider = Exclude<EmailProvider, 'smtp'>

/**
 * How each service takes one email. A new provider needs an entry here, or the type check fails.
 * A retry has the same `Idempotency-Key` or `Message-ID`, so the reader sees one email. Brevo has no lasting way to do this.
 */
const REQUESTS: { [P in HttpProvider]: (settings: EmailSettingsOf<P>, email: Email) => EmailRequest } = {
  // https://resend.com/docs/api-reference/emails/send-email
  resend({ apiKey }, { id, from, to, subject, text, html }) {
    const body = { from: `${from.name} <${from.address}>`, to: [to], subject, text, html }
    return {
      url: 'https://api.resend.com/emails',
      headers: { authorization: `Bearer ${apiKey}`, 'idempotency-key': retryKey(id, body) },
      body,
    }
  },
  // https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send
  sendgrid: ({ apiKey }, { messageId, from, to, subject, text, html }) => ({
    url: 'https://api.sendgrid.com/v3/mail/send',
    headers: { authorization: `Bearer ${apiKey}` },
    body: {
      personalizations: [{ to: [{ email: to }] }],
      from: { email: from.address, name: from.name },
      subject,
      content: [
        { type: 'text/plain', value: text },
        { type: 'text/html', value: html },
      ],
      headers: { 'Message-ID': messageId },
    },
  }),
  // https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/messages
  mailgun({ apiKey, domain, region }, { messageId, from, to, subject, text, html }) {
    const body = new FormData()
    const fields = {
      from: `${from.name} <${from.address}>`,
      to,
      subject,
      text,
      html,
      'h:Message-Id': messageId,
    }
    for (const [name, value] of Object.entries(fields)) body.set(name, value)
    return {
      url: `https://${region === 'eu' ? 'api.eu' : 'api'}.mailgun.net/v3/${domain}/messages`,
      headers: { authorization: `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}` },
      body,
    }
  },
  // https://postmarkapp.com/developer/api/email-api
  postmark: ({ apiKey }, { messageId, from, to, subject, text, html }) => ({
    url: 'https://api.postmarkapp.com/email',
    headers: { accept: 'application/json', 'x-postmark-server-token': apiKey },
    body: {
      From: `${from.name} <${from.address}>`,
      To: to,
      Subject: subject,
      TextBody: text,
      HtmlBody: html,
      Headers: [{ Name: 'Message-ID', Value: messageId }],
    },
  }),
  // https://developers.brevo.com/reference/send-transac-email
  brevo: ({ apiKey }, { from, to, subject, text, html }) => ({
    url: 'https://api.brevo.com/v3/smtp/email',
    headers: { 'api-key': apiKey },
    body: {
      sender: { email: from.address, name: from.name },
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html,
    },
  }),
  custom({ url, headers, body: template }, { id, from, to, subject, text, html }) {
    const body = fillEmailBody(template, { id, from: from.address, to, subject, text, html })
    return {
      url,
      headers: {
        'idempotency-key': retryKey(id, body),
        ...Object.fromEntries(headers.map(({ name, value }) => [name.toLowerCase(), value])),
      },
      body,
    }
  },
}

const REASON_MAX = 300

/** Services put the reason in different places of their answer */
type Refusal = { message?: unknown; Message?: unknown; errors?: { message?: unknown }[] } | null

function reasonIn(answer: string) {
  try {
    const refusal = JSON.parse(answer) as Refusal
    const reason = refusal?.message ?? refusal?.Message ?? refusal?.errors?.[0]?.message
    return typeof reason === 'string' ? reason.slice(0, REASON_MAX) : undefined
  } catch {
    return undefined
  }
}

async function sendByHttp({ url, headers, body }: EmailRequest) {
  const isForm = body instanceof FormData
  const response = await post('email service', {
    url,
    headers: { 'user-agent': NAME, ...(isForm ? {} : { 'content-type': 'application/json' }), ...headers },
    body: isForm ? body : JSON.stringify(body),
  })
  if (response.ok) return response.body?.cancel()
  if (response.status === 401) {
    await response.body?.cancel()
    throw new DeliveryError('The email service rejected the API key.')
  }
  const reason = reasonIn(await response.text().catch(() => ''))
  throw new DeliveryError(
    `The email service answered HTTP ${response.status}.${reason ? ` (${reason})` : ''}`,
  )
}

export async function sendEmail(settings: EmailSettings, message: Message) {
  const { from: address } = settings
  const email: Email = {
    ...message,
    from: { name: NAME, address },
    messageId: `<${message.id}@${address.split('@').at(-1)}>`,
  }
  if (settings.provider === 'smtp') return sendBySmtp(settings, email)
  const toRequest = REQUESTS[settings.provider] as (settings: EmailSettings, email: Email) => EmailRequest
  return sendByHttp(toRequest(settings, email))
}
