import type { AlertDeploy, AlertIssue, Evidence, IssuesNotice } from '@vittas/contracts'
import { count, impactNote, onEnvironment, pageLink, startedAt } from '@vittas/core'
import { clock, cut, type Message, scopeOf } from './message'

const { dateTime, zone } = clock

/** More than this are only counted */
export const ISSUES_SHOWN = 5

/** An error has a page that also groups what happened in other environments */
export const issuePath = ({ kind, id, fingerprint }: AlertIssue) =>
  kind === 'error' ? `/errors/${fingerprint}` : `/issues/${id}`

type ExceptionEvidence = Extract<Evidence, { type: 'exception' }>

/** What was thrown. Only an issue about an error has it as its own. */
export const exceptionOf = ({ kind, evidence }: AlertIssue) =>
  kind === 'error' ? evidence.find((item): item is ExceptionEvidence => item.type === 'exception') : undefined

/** One deploy often breaks several things, so it is named once */
export const suspectsOf = (issues: AlertIssue[]): AlertDeploy[] => [
  ...new Map(
    issues.flatMap(({ suspectDeploy }) =>
      suspectDeploy ? [[suspectDeploy.id, suspectDeploy] as const] : [],
    ),
  ).values(),
]

export function whenOf(issue: AlertIssue, at = dateTime(startedAt(issue))) {
  if (issue.worsenedAt !== null)
    return `The app handled it until ${at}. Since then requests fail because of it`
  return `${issue.reopenedAt === null ? 'First seen' : 'It was resolved, and happened again'} on ${at}`
}

export const howOften = (times: number) => `${count(times, 'time')} in the last 24 hours`

const suspectLine = ({ service, version, environment, ts }: AlertDeploy) =>
  `Likely cause: ${service} ${version}${onEnvironment(environment)}, deployed on ${dateTime(ts)}.`

/** Everything about the only one. What is not an error has its route in the title. */
function aboutOne(issue: AlertIssue, { project }: IssuesNotice) {
  const { kind, route, service, environment, times, impact } = issue
  const at = startedAt(issue)
  return [
    `${project.name}, ${kind === 'error' && route ? `${route} in ` : ''}${service}${onEnvironment(environment)}`,
    `${whenOf(issue, `${dateTime(at)} ${zone(at)}`)}${times === null ? '' : `, ${howOften(times)}`}.`,
    (impact && impactNote(impact)) ?? '',
  ].filter(Boolean)
}

/** Says where it happened when the rule doesn't, because the same error can be new in several environments */
function lineOf(issue: AlertIssue, { rule: { condition } }: IssuesNotice) {
  const where = condition.environment === null && onEnvironment(issue.environment)
  return `• ${cut(issue.title)}${where ? `,${where}` : ''}${knownAs(issue)}`
}

/** Why it is told although people may have seen it before */
function knownAs({ reopenedAt, worsenedAt }: AlertIssue) {
  if (worsenedAt !== null) return ', which the app no longer handles'
  return reopenedAt === null ? '' : ', back after it was resolved'
}

function aboutMany(notice: IssuesNotice) {
  const { project, rule, issues, total } = notice
  const shown = issues.slice(0, ISSUES_SHOWN)
  const rest = total - shown.length
  return [
    `${project.name}, ${rule.route ?? 'all routes'}${onEnvironment(rule.condition.environment)}`,
    ...shown.map((issue) => lineOf(issue, notice)),
    ...(rest > 0 ? [`and ${rest} more`] : []),
  ]
}

export function composeIssuesMessage(notice: IssuesNotice, publicUrl: string | undefined): Message {
  const { test, rule, issues, total } = notice
  const only = total === 1 ? issues[0]! : null
  return {
    title: `${test ? 'Test: ' : ''}${rule.name}: ${only ? cut(only.title) : count(total, 'new issue')}`,
    lines: [
      ...(only ? aboutOne(only, notice) : aboutMany(notice)),
      ...suspectsOf(issues.slice(0, ISSUES_SHOWN)).map(suspectLine),
    ],
    // The issue of a test has no page
    url: publicUrl ? pageLink(publicUrl, only && !test ? issuePath(only) : '/issues', scopeOf(notice)) : null,
  }
}
