import type { AlertError, AlertNotice, UsageNotice } from '@vittas/contracts'
import {
  clockIn,
  count,
  describeCondition,
  describeLimit,
  formatAlertValue,
  onEnvironment,
  pageLink,
  uptimeName,
} from '@vittas/core'

export type AlertMessage = { title: string; lines: string[]; url: string | null }

/** A line below the message, for only some of the people who get it. `link` is what the address is called in an email. */
export type Note = { text: string; link?: string; url?: string | null }

/** One message reaches people in several places, so it uses the zone of the server (`TZ`) and names it */
export const clock = clockIn()
const { dateTime, time, zone } = clock

export const ERRORS_SHOWN = 5
const TITLE_MAX = 200

/** Cutting through an emoji makes text that some receivers reject */
export const cut = (text: string) =>
  text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX).toWellFormed()}…` : text

/** The page to open first after getting the message */
function pageOf({ rule: { metric, routeId }, errors }: AlertNotice): [string, Record<string, string>] {
  if (metric === 'newError') {
    const [only] = errors
    return [only && errors.length === 1 ? `/errors/${only.fingerprint}` : '/issues', {}]
  }
  if (metric === 'down') return ['/uptime', {}]
  return [routeId ? `/routes/${routeId}` : '/requests', { measure: metric }]
}

/** What a link of the message shows: the project, in the environment that the rule watches */
export const scopeOf = ({ project, rule: { metric, environment } }: AlertNotice): Record<string, string> => ({
  project: project.slug,
  ...(metric !== 'down' && { environment: environment ?? 'all' }),
})

function urlOf(notice: AlertNotice, publicUrl: string) {
  const [path, search] = pageOf(notice)
  return pageLink(publicUrl, path, { ...scopeOf(notice), ...search })
}

/** Says where it happened when the rule doesn't, because the same error can be new in several environments */
function errorLine({ title, environment }: AlertError, rule: AlertNotice['rule']) {
  const where = rule.environment === null && onEnvironment(environment)
  return `• ${cut(title)}${where ? `,${where}` : ''}`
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
      ...errors.slice(0, ERRORS_SHOWN).map((error) => errorLine(error, rule)),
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
      (deploy) =>
        `${deploy.service} ${deploy.version}${onEnvironment(deploy.environment)} was deployed before that, at ${time(deploy.ts)}.`,
    ),
  ]
}

/** The same text on every channel. The first line has to make sense in a phone notification. */
export const composeMessage = (notice: AlertNotice, publicUrl: string | undefined): AlertMessage => ({
  title: `${notice.test ? 'Test: ' : ''}${notice.rule.name}: ${headlineOf(notice)}`,
  lines: [
    notice.address
      ? notice.project.name
      : `${notice.project.name}, ${notice.rule.route ?? 'all routes'}${onEnvironment(notice.rule.environment)}`,
    ...detailsOf(notice),
  ],
  url: publicUrl ? urlOf(notice, publicUrl) : null,
})

/** Nobody asked these people, so every email says why they get it and where to stop it */
export const everyoneNote = (organization: string, publicUrl: string | undefined): Note => ({
  text: `This goes to everyone in ${organization}. You can turn these emails off in your account.`,
  link: 'Open your account',
  url: publicUrl ? pageLink(publicUrl, '/account', {}) : null,
})

export const toText = ({ title, lines, url }: AlertMessage, note?: Note) =>
  [
    title,
    ...lines,
    ...(url ? [url] : []),
    ...(note ? ['', note.text, ...(note.url ? [note.url] : [])] : []),
  ].join('\n')

/** Many receivers refuse a body above 100 kB. `text` still says how many errors there are. */
const WEBHOOK_ERRORS = 50

export const toWebhook = (notice: AlertNotice | UsageNotice, message: AlertMessage) => ({
  text: toText(message),
  url: message.url,
  ...notice,
  ...('errors' in notice && { errors: notice.errors.slice(0, WEBHOOK_ERRORS) }),
})
