import type { SmtpSettings } from '@vittas/contracts'
import { createTransport } from 'nodemailer'
import { DeliveryError, REASON_MAX, SEND_TIMEOUT_MS } from '../post'
import type { Email } from './email'

type SmtpFailure = { code?: string; originalCode?: string; response?: string }

const SMTP_ERRORS: Record<string, string> = {
  EAUTH: 'The email server rejected the username or password.',
  EDNS: "Can't find the email server. Check the address.",
  ECONNECTION: "Couldn't reach the email server. Check the address and port.",
  ESOCKET: "Couldn't reach the email server. Check the address and port.",
  EABORT: `The email server took longer than ${SEND_TIMEOUT_MS / 1000} seconds. Check the address and port.`,
  ETLS: 'The email server cannot encrypt the connection, so the password was not sent.',
  EENVELOPE: 'The email server rejected the sender or recipient address.',
}

function explainSmtp({ code = '', originalCode = '', response }: SmtpFailure) {
  if (/CERT|SIGNATURE|ISSUER/.test(originalCode))
    return `The email server's certificate can't be trusted (${originalCode}).`
  const reason = SMTP_ERRORS[code] ?? 'The email server rejected the message.'
  return response ? `${reason} (${response.slice(0, REASON_MAX)})` : reason
}

export async function sendBySmtp(
  { host, port, username, password }: SmtpSettings,
  { from, to, messageId, subject, text, html }: Email,
) {
  const secure = port === 465
  const transport = createTransport({
    host,
    port,
    secure,
    // With a password, always encrypt and verify the server. Internal relays without a password often have a self-signed certificate.
    requireTLS: !secure && !!username,
    tls: { rejectUnauthorized: secure || !!username },
    auth: username ? { user: username, pass: password } : undefined,
  })
  // The timeouts of nodemailer start again with every step, so a slow server could take a minute
  const signal = AbortSignal.timeout(SEND_TIMEOUT_MS)
  try {
    await transport.sendMail({ from, to, messageId, subject, text, html, signal })
  } catch (cause) {
    throw new DeliveryError(explainSmtp(cause as SmtpFailure), { cause })
  } finally {
    transport.close()
  }
}
