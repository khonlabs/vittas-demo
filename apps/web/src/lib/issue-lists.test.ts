import { expect, test } from 'bun:test'
import type { Issue, IssuesPage } from '@vittas/contracts'
import { afterChange, summaryOf, totalOf } from './issue-lists'

const issue = (id: string, patch: Partial<Issue> = {}): Issue => ({
  id,
  kind: 'error',
  fingerprint: id,
  title: id,
  status: 'open',
  service: 'shop',
  environment: 'production',
  routeId: null,
  impact: 'failed',
  evidence: [],
  suspectDeploy: null,
  firstSeen: 0,
  lastSeen: 0,
  reopenedAt: null,
  worsenedAt: null,
  recoveredAt: null,
  ...patch,
})

const PAGE: IssuesPage = {
  view: 'open',
  total: 2,
  start: 0,
  previous: null,
  next: null,
  items: [issue('broken'), issue('retried', { impact: 'handled' })],
  counts: { open: 2, background: 0, resolved: 7, ignored: 0 },
  open: [
    { service: 'shop', count: 2, broken: 1, handled: 1, fromDeploy: 0 },
    { service: 'stock', count: 3, broken: 0, handled: 0, fromDeploy: 2 },
  ],
}

test('errors that the app handled are open, but not urgent', () => {
  expect(totalOf(PAGE.open)).toEqual({ count: 5, broken: 1, handled: 1, fromDeploy: 2, urgent: 4 })
  expect(totalOf([])).toMatchObject({ count: 0, urgent: 0 })
})

test('an issue that someone resolves leaves the list at once, and every number follows', () => {
  const after = afterChange(PAGE, 'broken', 'resolved')
  expect(after.items.map(({ id }) => id)).toEqual(['retried'])
  expect(after.counts).toEqual({ open: 1, background: 0, resolved: 8, ignored: 0 })
  expect(after.total).toBe(1)
  expect(totalOf(after.open)).toMatchObject({ count: 4, broken: 0 })
})

test('an error in the background that someone opens again goes back to its own list', () => {
  const ignored = issue('reset', { status: 'ignored', impact: 'background' })
  const counts = { open: 2, background: 0, resolved: 7, ignored: 1 }
  const page: IssuesPage = { ...PAGE, view: 'ignored', items: [ignored], counts }
  const after = afterChange(page, 'reset', 'open')
  expect(after.counts).toMatchObject({ open: 2, background: 1, ignored: 0 })
  expect(totalOf(after.open)).toEqual(totalOf(PAGE.open))
})

test('a list without the issue stays as it is, because it can be about something else', () =>
  expect(afterChange(PAGE, 'unknown', 'resolved')).toBe(PAGE))

test('the note about the open issues also reads well for a single one', () => {
  const open = (count: number, fromDeploy: number, handled: number) =>
    summaryOf([{ count, broken: 0, fromDeploy, handled }])
  expect(open(1, 1, 0)).toBe('It started with a deploy.')
  expect(open(1, 0, 1)).toBe('The app handled it.')
  expect(open(3, 3, 1)).toBe('All of them started with a deploy. The app handled 1 of them.')
  expect(open(3, 0, 0)).toBe('')
})
