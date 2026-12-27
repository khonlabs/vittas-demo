import type { AlertNotice } from '@vitthas/contracts'
import {
  clockIn,
  count,
  describeCondition,
  describeLimit,
  formatAlertValue,
  pageLink,
  uptimeName,
} from '@vitthas/core'

export type AlertMessage = { title: string; lines: string[]; url: string | null }

/** A line below the message, for only some of the people who get it */
type Note = { text: string; url: string | null }

/** One message reaches people in several places, so it uses the zone of the server (`TZ`) and names it */
const { dateTime, time, zone } = clockIn()

const ERRORS_SHOWN = 5
const TITLE_MAX = 200

/** Cutting through an emoji makes text that some receivers reject */
const cut = (text: string) => (text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX).toWellFormed()}…` : text)

/** The page to open first after getting the message */
function pageOf({ rule: { metric, routeId }, errors }: AlertNotice): [string, Record<string, string>] {
  if (metric === 'newError') {
    const [only] = errors
    return [only && errors.length === 1 ? `/errors/${only.fingerprint}` : '/issues', {}]
  }
  if (metric === 'down') return ['/uptime', {}]
  return [routeId ? `/routes/${routeId}` : '/requests', { measure: metric }]
}

function urlOf(notice: AlertNotice, publicUrl: string) {
  const [path, search] = pageOf(notice)
  return pageLink(publicUrl, path, { project: notice.project.slug, ...search })
}

function headlineOf({ event, rule, errors, address }: AlertNotice) {
  if (address) return `${cut(uptimeName(address.url))} is ${event === 'firing' ? 'down' : 'up again'}`
  if (rule.metric === 'newError')
    return event === 'firing'
      ? count(errors.length, 'new error')
      : `${errors.length} more ${errors.length === 1 ? 'new error' : 'new errors'}`
  return event === 'firing' ? describeLimit(rule) : 'back to normal'
}

function detailsOf({ event, rule, incident: { start, end, peak }, deploys, errors, address }: AlertNotice) {
  if (rule.metric === 'newError') {
    const rest = errors.length - ERRORS_SHOWN
    return [
      ...errors.slice(0, ERRORS_SHOWN).map(({ title }) => `• ${cut(title)}`),
      ...(rest > 0 ? [`and ${rest} more`] : []),
    ]
  }
  const highest = `Highest ${formatAlertValue(rule.metric, peak)}.`
  const period =
    end === null
      ? `since ${dateTime(start)} ${zone(start)}`
      : `from ${dateTime(start)} to ${dateTime(end)} ${zone(end)}`
  if (event === 'recovered')
    return [address ? `It was down ${period}.` : `Above the limit ${period}. ${highest}`]
  return [
    address ? `${address.reason}, ${period}.` : `${describeCondition(rule)}, ${period}. ${highest}`,
    ...(end === null ? [] : [address ? 'It is up again now.' : 'It is back to normal now.']),
    ...deploys.map(
      ({ service, version, ts }) => `${service} ${version} was deployed before that, at ${time(ts)}.`,
    ),
  ]
}

/** The same text on every channel. The first line has to make sense in a phone notification. */
export const composeMessage = (notice: AlertNotice, publicUrl: string | undefined): AlertMessage => ({
  title: `${notice.test ? 'Test: ' : ''}${notice.rule.name}: ${headlineOf(notice)}`,
  lines: [
    notice.address ? notice.project.name : `${notice.project.name}, ${notice.rule.route ?? 'all routes'}`,
    ...detailsOf(notice),
  ],
  url: publicUrl ? urlOf(notice, publicUrl) : null,
})

/** Nobody asked these people, so every email says why they get it and where to stop it */
export const everyoneNote = (organization: string, publicUrl: string | undefined): Note => ({
  text: `This goes to everyone in ${organization}. You can turn these emails off in your account.`,
  url: publicUrl ? pageLink(publicUrl, '/account', {}) : null,
})

export const toText = ({ title, lines, url }: AlertMessage, note?: Note) =>
  [
    title,
    ...lines,
    ...(url ? [url] : []),
    ...(note ? ['', note.text, ...(note.url ? [note.url] : [])] : []),
  ].join('\n')

const escapeHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

const toLink = (url: string, text: string) =>
  `<a href="${escapeHtml(url)}" style="color:#1d4ed8">${escapeHtml(text)}</a>`

export function toHtml({ title, lines, url }: AlertMessage, note?: Note) {
  const paragraphs = lines.map((line) => `<p style="margin:0 0 8px">${escapeHtml(line)}</p>`).join('')
  const link = url ? `<p style="margin:20px 0 0">${toLink(url, 'Open in Vitthas')}</p>` : ''
  const footer = note
    ? `<p style="margin:28px 0 0;font-size:13px;color:#737373">${escapeHtml(note.text)}${note.url ? ` ${toLink(note.url, 'Open your account')}` : ''}</p>`
    : ''
  return `<!doctype html><html lang="en"><body style="margin:0;padding:24px;font-family:sans-serif;font-size:15px;line-height:1.6;color:#111"><h1 style="margin:0 0 12px;font-size:18px;line-height:1.4">${escapeHtml(title)}</h1>${paragraphs}${link}${footer}</body></html>`
}

export const toWebhook = <Notice>(notice: Notice, message: AlertMessage) => ({
  text: toText(message),
  url: message.url,
  ...notice,
})
