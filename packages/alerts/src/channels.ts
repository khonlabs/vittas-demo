import type { AlertChannel, AlertNotice, EmailSettings, UsageNotice } from '@vitthas/contracts'
import { sendEmail } from './email/send'
import { type AlertMessage, composeMessage, toHtml, toText, toWebhook } from './message'
import { DeliveryError, post } from './post'
import { composeUsageMessage } from './usage-message'

/** Error text comes from the app, so it must never turn into a mention of everyone in the room */
const toSlack = (text: string) => ({
  text: text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
})
const toDiscord = (text: string) => ({ content: text.slice(0, 2000), allowed_mentions: { parse: [] } })

/** These chat services accept only their own format. Everything else gets the notice as JSON, see `AlertWebhookSchema` and `UsageWebhookSchema`. */
const CHATS: Record<string, (text: string) => unknown> = {
  'hooks.slack.com': toSlack,
  'chat.googleapis.com': (text) => ({ text }),
  'discord.com': toDiscord,
  'discordapp.com': toDiscord,
}

/** `id` stays the same on every retry, so the receiver knows it is the same message */
async function sendWebhook(url: string, id: string, body: unknown) {
  const response = await post('destination', {
    url,
    headers: { 'content-type': 'application/json', 'user-agent': 'Vitthas', 'webhook-id': id },
    body: JSON.stringify(body),
  })
  await response.body?.cancel()
  // The response body is not shown, because the URL may point to an internal service the user should not read
  if (!response.ok) throw new DeliveryError(`The destination answered HTTP ${response.status}`)
}

type Delivery = {
  target: string
  id: string
  /** The project or organization it is about, which starts the subject of an email */
  about: string
  notice: AlertNotice | UsageNotice
  message: AlertMessage
  email: EmailSettings | null
}

/** A new channel needs an entry here, or the type check fails */
const CHANNELS: Record<AlertChannel, (delivery: Delivery) => Promise<void>> = {
  async webhook({ target, id, notice, message }) {
    const chat = CHATS[new URL(target).hostname]
    await sendWebhook(target, id, chat ? chat(toText(message)) : toWebhook(notice, message))
  },
  async email({ target, id, about, message, email }) {
    if (!email)
      throw new DeliveryError(
        "This system can't send email yet. The person who installed Vitthas has to set up email in the settings first.",
      )
    await sendEmail(email, {
      to: target,
      id,
      subject: `[${about}] ${message.title}`,
      text: toText(message),
      html: toHtml(message),
    })
  },
}

export type Recipient = { channel: AlertChannel; target: string }
export type Sender = { email: EmailSettings | null; publicUrl: string | undefined }

/** Sends one alert to the receiver of a rule. Throws `DeliveryError` when it fails. */
export const sendAlert = (
  { channel, target }: Recipient,
  id: string,
  notice: AlertNotice,
  { email, publicUrl }: Sender,
) =>
  CHANNELS[channel]({
    target,
    id,
    about: notice.project.name,
    notice,
    message: composeMessage(notice, publicUrl),
    email,
  })

/** Says how much of the monthly limit is used. Throws `DeliveryError` when it fails. */
export const sendUsageNotice = (
  { channel, target }: Recipient,
  id: string,
  notice: UsageNotice,
  { email, publicUrl }: Sender,
) =>
  CHANNELS[channel]({
    target,
    id,
    about: notice.organization.name,
    notice,
    message: composeUsageMessage(notice, publicUrl),
    email,
  })
