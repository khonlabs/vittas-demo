import { expect, test } from 'bun:test'
import type { IssuesNotice, LevelNotice } from '@vittas/contracts'
import { composeMessage } from './compose-message'
import { everyoneNote, toText } from './message'
import {
  AT,
  DEPLOY,
  downNotice,
  issuesNotice,
  levelNotice,
  MIN,
  newError,
  SLOW_PRODUCTS,
  SLOWER,
} from './test-notice'

const text = (notice: LevelNotice | IssuesNotice, publicUrl?: string) =>
  toText(composeMessage(notice, publicUrl))

test('the first message gives the value, the time with its zone, the deploy before it, and a link to the right page', () => {
  expect(text(levelNotice(), 'https://vittas.example.com')).toBe(
    [
      'Slow products: Response time above 300 ms',
      'Talad Shop, GET /products on production',
      'Response time above 300 ms over 15 minutes, since 25 Dec 07:02 UTC. Highest 512 ms.',
      'catalog-api 2.4.0 on production was deployed before that, at 06:57.',
      'https://vittas.example.com/routes/a1b2?project=talad-shop&environment=production&measure=p95',
    ].join('\n'),
  )
})

test('a share of requests comes with how many there were, because 2 of 3 and 200 of 300 are not the same news', () => {
  const traffic = { series: [], requests: 31, affected: 8, routes: [] }
  const condition = { ...SLOW_PRODUCTS, metric: 'errorRate', threshold: 5 } as const
  const notice = levelNotice({
    rule: { name: 'Failing', route: null, condition },
    incident: { start: AT, end: null, peak: 25.8 },
    deploys: [],
    traffic,
  })
  expect(text(notice)).toContain(
    'Failure rate above 5% over 15 minutes, since 25 Dec 07:02 UTC. Highest 26%. 8 of 31 requests failed.',
  )
  expect(text(levelNotice({ traffic }))).toContain('Highest 512 ms. 8 of 31 requests took too long.')
})

test('the recovery message says how long it lasted, without a link when the system does not know its own address', () => {
  const incident = { start: AT, end: AT + 23 * MIN, peak: 512.4 }
  expect(text(levelNotice({ event: 'recovered', incident }))).toBe(
    [
      'Slow products: back to normal',
      'Talad Shop, GET /products on production',
      'Above the limit from 25 Dec 07:02 to 25 Dec 07:25 UTC. Highest 512 ms.',
    ].join('\n'),
  )
})

test('something that ended before the system could check says in one message that it is back to normal', () => {
  const lines = text(levelNotice({ incident: { start: AT, end: AT + 23 * MIN, peak: 512.4 } })).split('\n')
  expect(lines[0]).toBe('Slow products: Response time above 300 ms')
  expect(lines).toContain('It is back to normal now.')
})

test('a single new error is the title, with where it happened, how often, the likely cause and a link to it', () => {
  const error = newError({}, { times: 12, suspectDeploy: DEPLOY })
  expect(text(issuesNotice(error), 'http://localhost:3000')).toBe(
    [
      'New ones: TypeError: boom',
      'Talad Shop, POST /orders in order-api on production',
      'First seen on 25 Dec 07:02 UTC, 12 times in the last 24 hours.',
      'Likely cause: catalog-api 2.4.0 on production, deployed on 25 Dec 06:57.',
      'http://localhost:3000/errors/f0?project=talad-shop&environment=all',
    ].join('\n'),
  )
})

test('a route that got slower says so in the title, and links to its own page', () => {
  const lines = text(issuesNotice(SLOWER), 'http://localhost:3000').split('\n')
  expect(lines).toEqual([
    'New ones: GET /products slowed from 90 ms to 480 ms',
    'Talad Shop, catalog-api on production',
    'First seen on 25 Dec 07:02 UTC.',
    'Likely cause: catalog-api 2.4.0 on production, deployed on 25 Dec 06:57.',
    'http://localhost:3000/issues/i1?project=talad-shop&environment=all',
  ])
})

test('an issue that came back says that it was resolved before', () => {
  const back = newError({}, { reopenedAt: AT + 60 * MIN })
  expect(text(issuesNotice(back))).toContain(
    'It was resolved, and happened again on 25 Dec 08:02 UTC, 1 time in the last 24 hours.',
  )
  expect(text(issuesNotice(back, SLOWER))).toContain(
    '• TypeError: boom, on production, back after it was resolved',
  )
})

test('an error that the app handled until now says so, because people may have seen it before', () => {
  const worse = newError({}, { worsenedAt: AT + 60 * MIN })
  expect(text(issuesNotice(worse))).toContain(
    'The app handled it until 25 Dec 08:02 UTC. Since then requests fail because of it, 1 time in the last 24 hours.',
  )
  expect(text(issuesNotice(worse, SLOWER))).toContain(
    '• TypeError: boom, on production, which the app no longer handles',
  )
})

test('an error that arrived before its job had ended says that nobody knows yet what it did', () => {
  const early = newError({}, { route: null, impact: 'unknown' })
  expect(text(issuesNotice(early)).split('\n').slice(1)).toEqual([
    'Talad Shop, order-api on production',
    'First seen on 25 Dec 07:02 UTC, 1 time in the last 24 hours.',
    'No request or job around it has arrived. It may still run, or there is none, such as for code in a timer.',
  ])
})

test('several new issues are counted in the title and named up to five, with each likely cause once', () => {
  const errors = Array.from({ length: 8 }, (_, i) =>
    newError({ message: `E${i}` }, { suspectDeploy: i < 2 ? DEPLOY : null }),
  )
  expect(text({ ...issuesNotice(...errors), total: 70 }, 'http://localhost:3000')).toBe(
    [
      'New ones: 70 new issues',
      'Talad Shop, all routes',
      ...[0, 1, 2, 3, 4].map((i) => `• TypeError: E${i}, on production`),
      'and 65 more',
      'Likely cause: catalog-api 2.4.0 on production, deployed on 25 Dec 06:57.',
      'http://localhost:3000/issues?project=talad-shop&environment=all',
    ].join('\n'),
  )
})

test('new issues of a rule about one environment say it once, for all of them', () => {
  const notice = issuesNotice(newError(), newError())
  const rule = { ...notice.rule, condition: { ...notice.rule.condition, environment: 'staging' } }
  expect(
    text({ ...notice, rule }, 'http://localhost:3000')
      .split('\n')
      .slice(1),
  ).toEqual([
    'Talad Shop, all routes on staging',
    '• TypeError: boom',
    '• TypeError: boom',
    'http://localhost:3000/issues?project=talad-shop&environment=staging',
  ])
})

test('a test leads to the list of issues, because its example has no page', () => {
  const { title, url } = composeMessage(
    { ...issuesNotice(newError()), test: true },
    'https://vittas.example.com',
  )
  expect(title).toStartWith('Test: ')
  expect(url).toBe('https://vittas.example.com/issues?project=talad-shop&environment=all')
})

test('a project named with digits only is still text when the web app reads it from the link', () => {
  const { url } = composeMessage(
    levelNotice({ project: { slug: '2026', name: '2026' } }),
    'http://localhost:3000',
  )
  expect(new URL(url!).searchParams.get('project')).toBe('"2026"')
})

test('a message to everyone ends with why this person gets it and where to turn it off', () => {
  const note = everyoneNote('Shop & Co', 'https://vittas.example.com')
  expect(toText(composeMessage(levelNotice(), undefined), note).split('\n').slice(-3)).toEqual([
    '',
    'This goes to everyone in Shop & Co. You can turn these emails off in your account.',
    'https://vittas.example.com/account',
  ])
})

test('an address that is down is named in the first line, with the reason and a link to the uptime page', () => {
  expect(text(downNotice(), 'https://vittas.example.com')).toBe(
    [
      'Site: shop.example.com/health is down',
      'Talad Shop',
      'HTTP 503, since 25 Dec 07:02 UTC.',
      'catalog-api 2.4.0 on production was deployed before that, at 06:57.',
      'https://vittas.example.com/uptime?project=talad-shop',
    ].join('\n'),
  )
  const incident = { start: AT, end: AT + 23 * MIN, peak: 1 }
  expect(text(downNotice({ event: 'recovered', incident }))).toBe(
    [
      'Site: shop.example.com/health is up again',
      'Talad Shop',
      'It was down from 25 Dec 07:02 to 25 Dec 07:25 UTC.',
    ].join('\n'),
  )
})
