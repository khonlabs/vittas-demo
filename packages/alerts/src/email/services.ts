import { createHash } from 'node:crypto'
import { isIPv6 } from 'node:net'
import { type EmailSettings, type EmailSettingsOf, fillEmailBody } from '@vittas/contracts'
import { addressOf, type Email } from './email'

/*
 * How each service takes an email. Each function makes the request of one service, and `send.ts` sends it.
 */

/** Header names are in lowercase, so one from the settings replaces ours. A body other than a form is sent as JSON. */
export type EmailRequest = { url: string; headers: Record<string, string>; body: unknown }

/** Where the services are that have one address for everybody */
const ADDRESSES = {
  resend: 'https://api.resend.com/emails',
  nightmail: 'https://nightmail.dev/v1/emails/send',
  sendgrid: 'https://api.sendgrid.com/v3/mail/send',
  postmark: 'https://api.postmarkapp.com/email',
  brevo: 'https://api.brevo.com/v3/smtp/email',
}
const MAILGUN_ADDRESSES = { us: 'https://api.mailgun.net', eu: 'https://api.eu.mailgun.net' }

/** The server that takes the emails, as a URL with its port when that is not the usual one */
export function emailServer(settings: EmailSettings) {
  switch (settings.provider) {
    case 'smtp':
      return `smtp://${isIPv6(settings.host) ? `[${settings.host}]` : settings.host}:${settings.port}`
    case 'custom':
      return settings.url
    case 'mailgun':
      return MAILGUN_ADDRESSES[settings.region]
    default:
      return ADDRESSES[settings.provider]
  }
}

/**
 * The same for every retry, so a service that already has the email drops it.
 * Services refuse a known key with another body, so correcting the sender or recipient gives a new key.
 */
const retryKey = (id: string, body: unknown) =>
  createHash('sha256').update(id).update(JSON.stringify(body)).digest('hex')

/** https://resend.com/docs/api-reference/emails/send-email */
export function toResend({ apiKey }: EmailSettingsOf<'resend'>, email: Email): EmailRequest {
  const { id, from, to, subject, text, html } = email
  const body = { from: addressOf(from), to: [to], subject, text, html }
  return {
    url: ADDRESSES.resend,
    headers: { authorization: `Bearer ${apiKey}`, 'idempotency-key': retryKey(id, body) },
    body,
  }
}

/** https://nightmail.dev/docs/operations/sendEmail.md */
export function toNightmail({ apiKey }: EmailSettingsOf<'nightmail'>, email: Email): EmailRequest {
  const { id, from, to, subject, text, html } = email
  const body = { from: addressOf(from), to, subject, text, html }
  return {
    url: ADDRESSES.nightmail,
    headers: { authorization: `Bearer ${apiKey}`, 'idempotency-key': retryKey(id, body) },
    body,
  }
}

/** https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send */
export function toSendGrid({ apiKey }: EmailSettingsOf<'sendgrid'>, email: Email): EmailRequest {
  const { messageId, from, to, subject, text, html } = email
  return {
    url: ADDRESSES.sendgrid,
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
  }
}

/** https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/messages */
export function toMailgun(settings: EmailSettingsOf<'mailgun'>, email: Email): EmailRequest {
  const { apiKey, domain, region } = settings
  const body = new FormData()
  body.set('from', addressOf(email.from))
  body.set('to', email.to)
  body.set('subject', email.subject)
  body.set('text', email.text)
  body.set('html', email.html)
  body.set('h:Message-Id', email.messageId)
  return {
    url: `${MAILGUN_ADDRESSES[region]}/v3/${domain}/messages`,
    headers: { authorization: `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}` },
    body,
  }
}

/** https://postmarkapp.com/developer/api/email-api */
export function toPostmark({ apiKey }: EmailSettingsOf<'postmark'>, email: Email): EmailRequest {
  return {
    url: ADDRESSES.postmark,
    headers: { accept: 'application/json', 'x-postmark-server-token': apiKey },
    body: {
      From: addressOf(email.from),
      To: email.to,
      Subject: email.subject,
      TextBody: email.text,
      HtmlBody: email.html,
      Headers: [{ Name: 'Message-ID', Value: email.messageId }],
    },
  }
}

/** https://developers.brevo.com/reference/send-transac-email. It has no lasting way to recognize a retry. */
export function toBrevo({ apiKey }: EmailSettingsOf<'brevo'>, email: Email): EmailRequest {
  const { from, to, subject, text, html } = email
  return {
    url: ADDRESSES.brevo,
    headers: { 'api-key': apiKey },
    body: {
      sender: { email: from.address, name: from.name },
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html,
    },
  }
}

/** Any other service, the way the operator described it */
export function toCustom(settings: EmailSettingsOf<'custom'>, email: Email): EmailRequest {
  const { id, from, to, subject, text, html } = email
  const body = fillEmailBody(settings.body, { id, from: from.address, to, subject, text, html })
  const headers = settings.headers.map(({ name, value }) => [name.toLowerCase(), value])
  return {
    url: settings.url,
    headers: { 'idempotency-key': retryKey(id, body), ...Object.fromEntries(headers) },
    body,
  }
}
