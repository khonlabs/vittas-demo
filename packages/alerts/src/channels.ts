import type { AlertNotice, EmailSettings, UsageNotice } from '@vitthas/contracts'
import { sendEmail } from './email/send'
import { type AlertMessage, composeMessage, everyoneNote, toHtml, toText, toWebhook } from './message'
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

export type Notice = AlertNotice | UsageNotice
export type Sender = { email: EmailSettings | null; publicUrl: string | undefined }

/** Where one message goes. `everyoneIn` names the organization when this person gets it only because it goes to everyone there. */
export type Recipient =
  { channel: 'webhook'; target: string } | { channel: 'email'; target: string; everyoneIn?: string }

const compose = (notice: Notice, publicUrl: string | undefined): AlertMessage =>
  notice.event === 'usage' ? composeUsageMessage(notice, publicUrl) : composeMessage(notice, publicUrl)

/** Sends one message to one place. `id` stays the same on every attempt. Throws `DeliveryError` when it fails. */
export async function sendNotice(
  recipient: Recipient,
  id: string,
  notice: Notice,
  { email, publicUrl }: Sender,
) {
  const message = compose(notice, publicUrl)
  if (recipient.channel === 'webhook') {
    const chat = CHATS[new URL(recipient.target).hostname]
    return sendWebhook(recipient.target, id, chat ? chat(toText(message)) : toWebhook(notice, message))
  }
  if (!email)
    throw new DeliveryError(
      "This system can't send email yet. The person who installed Vitthas has to set up email in the settings first.",
    )
  const { target, everyoneIn } = recipient
  const about = notice.event === 'usage' ? notice.organization : notice.project
  const note = everyoneIn === undefined ? undefined : everyoneNote(everyoneIn, publicUrl)
  await sendEmail(email, {
    to: target,
    id,
    subject: `[${about.name}] ${message.title}`,
    text: toText(message, note),
    html: toHtml(message, note),
  })
}
