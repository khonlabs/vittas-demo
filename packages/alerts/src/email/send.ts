import type { EmailSettings } from '@vitthas/contracts'
import { DeliveryError, post } from '../post'
import type { Email } from './email'
import {
  type EmailRequest,
  toBrevo,
  toCustom,
  toMailgun,
  toNightmail,
  toPostmark,
  toResend,
  toSendGrid,
} from './services'
import { sendBySmtp } from './smtp'

const SENDER = 'Vitthas'
const REASON_MAX = 300

/** Services put the reason in different places of their answer */
type Refusal = {
  message?: unknown
  Message?: unknown
  error?: { message?: unknown }
  errors?: { message?: unknown }[]
} | null

function reasonIn(answer: string) {
  try {
    const refusal = JSON.parse(answer) as Refusal
    const reason =
      refusal?.message ?? refusal?.Message ?? refusal?.error?.message ?? refusal?.errors?.[0]?.message
    return typeof reason === 'string' ? reason.slice(0, REASON_MAX) : undefined
  } catch {
    return undefined
  }
}

async function sendByHttp({ url, headers, body }: EmailRequest) {
  const isForm = body instanceof FormData
  const response = await post('email service', {
    url,
    headers: { 'user-agent': SENDER, ...(isForm ? {} : { 'content-type': 'application/json' }), ...headers },
    body: isForm ? body : JSON.stringify(body),
  })
  const answer = await response.text().catch(() => '')
  if (response.ok) return
  if (response.status === 401) throw new DeliveryError('The email service rejected the API key.')
  const reason = reasonIn(answer)
  throw new DeliveryError(
    `The email service answered HTTP ${response.status}.${reason ? ` (${reason})` : ''}`,
  )
}

/** `id` stays the same on every retry. Throws `DeliveryError` when it fails. */
export function sendEmail(settings: EmailSettings, message: Omit<Email, 'from' | 'messageId'>) {
  const { from: address } = settings
  const email: Email = {
    ...message,
    from: { name: SENDER, address },
    messageId: `<${message.id}@${address.split('@').at(-1)}>`,
  }
  switch (settings.provider) {
    case 'resend':
      return sendByHttp(toResend(settings, email))
    case 'nightmail':
      return sendByHttp(toNightmail(settings, email))
    case 'sendgrid':
      return sendByHttp(toSendGrid(settings, email))
    case 'mailgun':
      return sendByHttp(toMailgun(settings, email))
    case 'postmark':
      return sendByHttp(toPostmark(settings, email))
    case 'brevo':
      return sendByHttp(toBrevo(settings, email))
    case 'custom':
      return sendByHttp(toCustom(settings, email))
    case 'smtp':
      return sendBySmtp(settings, email)
  }
}
