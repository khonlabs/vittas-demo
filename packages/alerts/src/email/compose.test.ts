import { expect, test } from 'bun:test'
import type { AlertNotice, AlertTraffic, UsageNotice } from '@vittas/contracts'
import { everyoneNote } from '../message'
import { AT, DEPLOY, DOWN, errorOf, MIN, newErrors, noticeOf } from '../test-notice'
import { composeEmail, composeTestEmail } from './compose'

const PUBLIC_URL = 'https://vittas.example.com'
const ON_PRODUCTION = 'project=talad-shop&amp;environment=production'
/** `--critical` of the web app, the color of everything above the limit */
const RED = 'background-color:rgb(220,29,42)'

const TRAFFIC: AlertTraffic = {
  series: [90, null, 280, 420, 512].map((value, index) => ({ ts: AT + (index - 4) * 2 * MIN, value })),
  requests: 1240,
  affected: 132,
  routes: [
    { id: 'r1', name: 'GET /products', service: 'catalog-api', requests: 420, affected: 118, value: 812 },
  ],
}
const EVERY_ROUTE = { ...noticeOf().rule, routeId: null, route: null }
const FAILING = { ...EVERY_ROUTE, name: 'Failing', metric: 'errorRate', threshold: 5 } as const
const USAGE: UsageNotice = {
  event: 'usage',
  test: false,
  organization: { id: '01a2ae4a-0000-7000-8000-000000000001', name: 'Backend' },
  month: '2026-12',
  percent: 80,
  usedBytes: 8_100_000_000,
  limitBytes: 10_000_000_000,
  estimatedBytes: 12_400_000_000,
}

const htmlOf = async (notice: AlertNotice | UsageNotice, publicUrl: string | undefined = PUBLIC_URL) =>
  (await composeEmail(notice, publicUrl)).html

/** What a person reads, without the preview that only shows in a list of emails */
const read = (html: string) =>
  html
    .replace(/<div [^>]*data-skip-in-text[\s\S]*?<\/div><\/div>/, '')
    .replace(/<(style|title)>[\s\S]*?<\/\1>|<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, '\n')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replace(/\s*\n\s*/g, '\n')
const linksIn = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map(([, url]) => url!)

test('slow requests come with how many there were, which routes they hit and what was deployed before', async () => {
  const html = await htmlOf(noticeOf({ rule: EVERY_ROUTE, traffic: TRAFFIC }))
  const text = read(html)
  for (const part of [
    'Response time above 300 ms',
    'Highest\n512 ms',
    'Too slow\n132\nof 1,240 requests',
    'GET /products\ncatalog-api\n812 ms\n118 of 420',
    'catalog-api 2.4.0 on production\n: Join prices\nReplaced 2.3.1 on 25 Dec 06:57 by Ann',
  ])
    expect(text).toContain(part)
  expect(linksIn(html)).toEqual([
    `${PUBLIC_URL}/requests?${ON_PRODUCTION}&amp;measure=p95`,
    `${PUBLIC_URL}/deploys/d1?${ON_PRODUCTION}`,
    `${PUBLIC_URL}/routes/r1?${ON_PRODUCTION}`,
    `${PUBLIC_URL}/alerts?${ON_PRODUCTION}`,
  ])
})

test('the chart has a red bar for each value above the limit, and no other', async () => {
  const html = await htmlOf(noticeOf({ traffic: TRAFFIC }))
  expect(html.split(RED)).toHaveLength(1 + 2)
})

test('a failure rate comes with the errors behind it', async () => {
  const errors = [errorOf({ count: 1200 })]
  const text = read(await htmlOf(noticeOf({ rule: FAILING, traffic: TRAFFIC, errors })))
  expect(text).toContain('Failed\n132\nof 1,240 requests')
  expect(text).toContain(
    'Errors behind it\nTypeError: boom\nPOST /orders, order-api 1.8.0 on production\n1,200×',
  )
})

test('a single new error says where in the code it broke and which deploy probably caused it', async () => {
  const stack = [
    { fn: 'applyDiscount', file: 'src/pricing.ts', line: 48, inApp: true },
    { fn: 'createOrder', file: 'src/orders.ts', line: 12, inApp: true },
  ]
  const text = read(await htmlOf(noticeOf(newErrors(errorOf({ count: 12, stack, suspectDeploy: DEPLOY })))))
  for (const part of [
    'TypeError\nboom',
    'Route\nPOST /orders',
    'Service\norder-api 1.8.0',
    'Happened\n12 times since 25 Dec 07:02',
    'Where it broke\napplyDiscount\nsrc/pricing.ts:48\ncreateOrder',
    'Likely cause\ncatalog-api 2.4.0 on production',
  ])
    expect(text).toContain(part)
})

test('many new errors are named up to five, and the rest is counted', async () => {
  const errors = Array.from({ length: 8 }, (_, i) => errorOf({ title: `E${i}`, fingerprint: `f${i}` }))
  const html = await htmlOf(noticeOf(newErrors(...errors)))
  expect(read(html)).toContain('8 new errors')
  expect(linksIn(html).filter((url) => url.includes('/errors/'))).toHaveLength(5)
  expect(read(html).replaceAll('\n', ' ')).toContain('And 3 more.')
})

test('an address that is down comes with its latest checks, and later with how long it was down', async () => {
  const down = read(await htmlOf(noticeOf(DOWN)))
  expect(down).toContain('shop.example.com/health is down')
  expect(down).toContain('Failed\n1\nof the last 3 checks')
  const incident = { start: AT, end: AT + 83 * MIN, peak: 1 }
  const up = read(await htmlOf(noticeOf({ ...DOWN, event: 'recovered', incident })))
  expect(up).toContain('shop.example.com/health is up again')
  expect(up).toContain('Lasted\n1 h 23 min')
})

test('the first check of an address has no history to show', async () => {
  const address = { ...DOWN.address!, checks: DOWN.address!.checks.slice(-1) }
  const html = read(await htmlOf(noticeOf({ ...DOWN, address })))
  expect(html).toContain('shop.example.com/health is down')
  expect(html).not.toContain('Failed')
  expect(html).not.toContain('Latest checks')
})

test('text from the app cannot inject HTML', async () => {
  const message = '<img src=x onerror=alert(1)>'
  const html = await htmlOf(noticeOf(newErrors(errorOf({ message, title: `Error: ${message}` }))))
  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  expect(html).not.toContain('<img')
})

test('an email loads nothing from the internet, because Vittas often runs where the reader cannot reach it', async () => {
  const emails = await Promise.all([
    htmlOf(noticeOf({ rule: FAILING, traffic: TRAFFIC, errors: [errorOf()] })),
    htmlOf(noticeOf(newErrors(errorOf()))),
    htmlOf(noticeOf(DOWN)),
    htmlOf(USAGE),
    composeTestEmail().then(({ html }) => html),
  ])
  for (const html of emails) expect(html).not.toMatch(/<img|<link|<script|url\(|@import/)
})

test('without a public address nothing is a link', async () => {
  const notice = noticeOf({ rule: FAILING, traffic: TRAFFIC, errors: [errorOf()] })
  const { html } = await composeEmail(notice, undefined, everyoneNote('Shop & Co', undefined))
  expect(linksIn(html)).toEqual([])
  expect(html).toContain('This goes to everyone in Shop &amp; Co.')
})

test('a test says that its numbers are examples, and only links to pages that exist', async () => {
  const html = await htmlOf(noticeOf({ test: true, rule: EVERY_ROUTE, traffic: TRAFFIC }))
  expect(read(html)).toContain('This is a test. The numbers are examples.')
  expect(linksIn(html)).toEqual([`${PUBLIC_URL}/requests?${ON_PRODUCTION}&amp;measure=p95`])
})

test('the same notice always gives the same email, so a service can tell that a retry is not a new one', async () => {
  const notice = noticeOf({ traffic: TRAFFIC })
  expect(await composeEmail(notice, PUBLIC_URL)).toEqual(await composeEmail(notice, PUBLIC_URL))
})

test('a monthly limit shows what is used and what the month will probably end with', async () => {
  const text = read(await htmlOf(USAGE))
  expect(text).toContain('80% of the monthly limit is used')
  expect(text).toContain('Stored\n8.1 GB\nLimit\n10 GB\nMonth end\n12.4 GB')
  expect(read(await htmlOf({ ...USAGE, estimatedBytes: null }))).not.toContain('Month end')
})
