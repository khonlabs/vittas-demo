import type { AlertNotice, UsageNotice } from '@vittas/contracts'
import { clockIn, pageLink } from '@vittas/core'

export type Notice = AlertNotice | UsageNotice

/** The same text on every channel. The title has to make sense in a phone notification. */
export type Message = { title: string; lines: string[]; url: string | null }

/** A line below the message, for only some of the people who get it. `link` is what the address is called in an email. */
export type Note = { text: string; link?: string; url?: string | null }

/** One message reaches people in several places, so it uses the zone of the server (`TZ`) and names it */
export const clock = clockIn()

const TITLE_MAX = 200

/** Cutting through an emoji makes text that some receivers reject */
export const cut = (text: string) =>
  text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX).toWellFormed()}…` : text

/** What a link of an alert shows: the project, in the environment that the rule watches */
export const scopeOf = ({ project, rule: { condition } }: AlertNotice): Record<string, string> => ({
  project: project.slug,
  ...(condition.metric !== 'down' && { environment: condition.environment ?? 'all' }),
})

/** Nobody asked these people, so every email says why they get it and where to stop it */
export const everyoneNote = (organization: string, publicUrl: string | undefined): Note => ({
  text: `This goes to everyone in ${organization}. You can turn these emails off in your account.`,
  link: 'Open your account',
  url: publicUrl ? pageLink(publicUrl, '/account', {}) : null,
})

export const toText = ({ title, lines, url }: Message, note?: Note) =>
  [
    title,
    ...lines,
    ...(url ? [url] : []),
    ...(note ? ['', note.text, ...(note.url ? [note.url] : [])] : []),
  ].join('\n')

export const toWebhook = (notice: Notice, message: Message) => ({
  text: toText(message),
  url: message.url,
  ...notice,
})
