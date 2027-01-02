import type { LevelNotice } from '@vittas/contracts'
import {
  describeCondition,
  describeCounted,
  describeLimit,
  formatAlertValue,
  onEnvironment,
  pageLink,
  uptimeName,
} from '@vittas/core'
import { clock, cut, type Message, scopeOf } from './message'

const { dateTime, time, zone } = clock

/** The page to open first after getting the message */
function pageOf({ rule: { condition } }: LevelNotice): [string, Record<string, string>] {
  if (condition.metric === 'down') return ['/uptime', {}]
  const { metric, routeId } = condition
  return [routeId ? `/routes/${routeId}` : '/requests', { measure: metric }]
}

function urlOf(notice: LevelNotice, publicUrl: string) {
  const [path, search] = pageOf(notice)
  return pageLink(publicUrl, path, { ...scopeOf(notice), ...search })
}

function headlineOf({ event, rule: { condition }, address }: LevelNotice) {
  if (address) return `${cut(uptimeName(address.url))} is ${event === 'firing' ? 'down' : 'up again'}`
  return event === 'firing' ? describeLimit(condition) : 'back to normal'
}

const placeOf = ({ project, rule: { route, condition } }: LevelNotice) =>
  condition.metric === 'down'
    ? project.name
    : `${project.name}, ${route ?? 'all routes'}${onEnvironment(condition.environment)}`

/** How far it went, and how many requests are behind that */
function extentOf({ rule: { condition }, incident: { peak }, traffic }: LevelNotice) {
  if (condition.metric === 'down') return ''
  const highest = ` Highest ${formatAlertValue(condition.metric, peak)}.`
  return traffic ? `${highest} ${describeCounted(condition, traffic)}.` : highest
}

function whatHappened(notice: LevelNotice) {
  const {
    event,
    rule: { condition },
    incident: { start, end },
    address,
  } = notice
  const period =
    end === null
      ? `since ${dateTime(start)} ${zone(start)}`
      : `from ${dateTime(start)} to ${dateTime(end)} ${zone(end)}`
  if (event === 'recovered')
    return `${address ? 'It was down' : 'Above the limit'} ${period}.${extentOf(notice)}`
  return `${address ? address.reason : describeCondition(condition)}, ${period}.${extentOf(notice)}`
}

export const composeLevelMessage = (notice: LevelNotice, publicUrl: string | undefined): Message => {
  const { event, test, rule, incident, deploys, address } = notice
  const isNews = event === 'firing'
  return {
    title: `${test ? 'Test: ' : ''}${rule.name}: ${headlineOf(notice)}`,
    lines: [
      placeOf(notice),
      whatHappened(notice),
      ...(isNews && incident.end !== null
        ? [address ? 'It is up again now.' : 'It is back to normal now.']
        : []),
      ...(isNews ? deploys : []).map(
        (deploy) =>
          `${deploy.service} ${deploy.version}${onEnvironment(deploy.environment)} was deployed before that, at ${time(deploy.ts)}.`,
      ),
    ],
    url: publicUrl ? urlOf(notice, publicUrl) : null,
  }
}
