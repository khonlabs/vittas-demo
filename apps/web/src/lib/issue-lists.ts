import type { Issue, IssuesPage, IssueStatus, IssueView } from '@vittas/contracts'
import { failsRequests } from '@vittas/core/impact'

type Open = Omit<IssuesPage['open'][number], 'service'>

const add = (a: Open, b: Open, times = 1): Open => ({
  count: a.count + b.count * times,
  broken: a.broken + b.broken * times,
  handled: a.handled + b.handled * times,
  fromDeploy: a.fromDeploy + b.fromDeploy * times,
})
const NONE: Open = { count: 0, broken: 0, handled: 0, fromDeploy: 0 }

/** The open issues of these services together. `urgent` are those that the app did not handle by itself. */
export function totalOf(open: Open[]) {
  const all = open.reduce((sum, one) => add(sum, one), NONE)
  return { ...all, urgent: all.count - all.handled }
}

/** What to know about the open issues before reading them one by one */
export function summaryOf(open: Open[]) {
  const { count, fromDeploy, handled } = totalOf(open)
  const some = (n: number, one: string, all: string) => (n < count ? `${n} of them` : count === 1 ? one : all)
  const parts = [
    fromDeploy > 0 && `${some(fromDeploy, 'It', 'All of them')} started with a deploy.`,
    handled > 0 && `The app handled ${some(handled, 'it', 'all of them')}.`,
  ]
  return parts.filter(Boolean).join(' ')
}

const viewOf = ({ status, impact }: Pick<Issue, 'status' | 'impact'>): IssueView =>
  status === 'open' && impact === 'background' ? 'background' : status

const asOpen = (issue: Issue): Open => ({
  count: 1,
  broken: Number(failsRequests(issue)),
  handled: Number(issue.impact === 'handled'),
  fromDeploy: Number(issue.suspectDeploy !== null),
})

/** What a page of issues shows until the server answers again: one of them has moved to another list */
export function afterChange(page: IssuesPage, id: string, status: IssueStatus): IssuesPage {
  const issue = page.items.find((item) => item.id === id)
  if (!issue || issue.status === status) return page
  const from = viewOf(issue)
  const to = viewOf({ ...issue, status })
  const times = Number(to === 'open') - Number(from === 'open')
  const { service } = issue
  const others = page.open.filter((one) => one.service !== service)
  const own = page.open.find((one) => one.service === service) ?? NONE
  return {
    ...page,
    total: page.total - 1,
    items: page.items.filter((item) => item !== issue),
    counts: { ...page.counts, [from]: page.counts[from] - 1, [to]: page.counts[to] + 1 },
    open: [...others, { service, ...add(own, asOpen(issue), times) }],
  }
}
