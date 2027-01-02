import type { AlertNotice, EmailSettings, UsageNotice } from '@vittas/contracts'
import { composeEmail } from './email/compose'
import { sendEmail } from './email/send'
import { composeMessage, everyoneNote, toText, toWebhook } from './message'
import { DeliveryError, post } from './post'
import { composeUsageMessage } from './usage-message'

/* Error text comes from the app, so it must never turn into a mention of everyone in the room */

const toSlack = (text: string) => ({
  text: text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
})
/** It has no way to escape a mention such as `<users/all>`. A space without width breaks it and looks the same. */
const toGoogleChat = (text: string) => ({ text: text.replaceAll('<', '<\u200b') })
const toDiscord = (text: string) => ({ content: text.slice(0, 2000), allowed_mentions: { parse: [] } })

/** These chat services accept only their own format. Everything else gets the notice as JSON, see `AlertWebhookSchema` and `UsageWebhookSchema`. */
const CHATS: Record<string, (text: string) => unknown> = {
  'hooks.slack.com': toSlack,
  'chat.googleapis.com': toGoogleChat,
  'discord.com': toDiscord,
  'discordapp.com': toDiscord,
}

/**
 * Answers about the message itself: bad request, too large, unsupported format and invalid content.
 * All others can change, such as a 404 from a proxy while the app behind it starts again.
 */
const REFUSES_MESSAGE = new Set([400, 413, 415, 422])

/** `id` stays the same on every retry, so the receiver knows it is the same message */
async function sendWebhook(url: string, id: string, body: unknown, send: typeof fetch) {
  const response = await post('destination', {
    url,
    headers: { 'content-type': 'application/json', 'user-agent': 'Vittas', 'webhook-id': id },
    body: JSON.stringify(body),
    fetch: send,
  })
  await response.body?.cancel()
  // The response body is not shown, because the URL may point to an internal service the user should not read
  if (REFUSES_MESSAGE.has(response.status))
    throw new DeliveryError(
      `The destination refused the message (HTTP ${response.status}). Check that it accepts the format that Vittas sends.`,
      { isFinal: true },
    )
  if (!response.ok) throw new DeliveryError(`The destination answered HTTP ${response.status}`)
}

export type Notice = AlertNotice | UsageNotice
export type Sender = {
  email: EmailSettings | null
  publicUrl: string | undefined
  /** Decides which addresses a webhook can have, see `outbound` */
  fetch: typeof fetch
}

/** Where one message goes. `everyoneIn` names the organization when this person gets it only because it goes to everyone there. */
export type Recipient =
  { channel: 'webhook'; target: string } | { channel: 'email'; target: string; everyoneIn?: string }

/** Sends one message to one place. `id` stays the same on every attempt. Throws `DeliveryError` when it fails. */
export async function sendNotice(
  recipient: Recipient,
  id: string,
  notice: Notice,
  { email, publicUrl, fetch }: Sender,
) {
  if (recipient.channel === 'webhook') {
    const message =
      notice.event === 'usage' ? composeUsageMessage(notice, publicUrl) : composeMessage(notice, publicUrl)
    const chat = CHATS[new URL(recipient.target).hostname]
    return sendWebhook(recipient.target, id, chat ? chat(toText(message)) : toWebhook(notice, message), fetch)
  }
  if (!email)
    throw new DeliveryError(
      "This system can't send email yet. The person who installed Vittas has to set up email in the settings first.",
    )
  const { target, everyoneIn } = recipient
  const note = everyoneIn === undefined ? undefined : everyoneNote(everyoneIn, publicUrl)
  await sendEmail(email, { to: target, id, ...(await composeEmail(notice, publicUrl, note)) })
}
