import { expect, test } from 'bun:test'
import type { Issue, IssuesPage } from '@vittas/contracts'
import { afterChange, totalOf } from './issue-lists'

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
  page: 1,
  pageSize: 100,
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
