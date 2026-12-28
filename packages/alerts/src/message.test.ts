import { expect, test } from 'bun:test'
import type { AlertNotice } from '@vittas/contracts'
import { composeMessage, everyoneNote, toText } from './message'
import { AT, DOWN, errorOf, MIN, newErrors, noticeOf } from './test-notice'

const text = (overrides?: Partial<AlertNotice>, publicUrl?: string) =>
  toText(composeMessage(noticeOf(overrides), publicUrl))

test('the first message gives the value, the time with its zone, the deploy before it, and a link to the right page', () => {
  expect(text({}, 'https://vittas.example.com')).toBe(
    [
      'Slow products: Response time above 300 ms',
      'Talad Shop, GET /products on production',
      'Response time above 300 ms over 15 minutes, since 25 Dec 07:02 UTC. Highest 512 ms.',
      'catalog-api 2.4.0 on production was deployed before that, at 06:57.',
      'https://vittas.example.com/routes/a1b2?project=talad-shop&environment=production&measure=p95',
    ].join('\n'),
  )
})

test('the recovery message says how long it lasted, without a link when the system does not know its own address', () => {
  expect(text({ event: 'recovered', incident: { start: AT, end: AT + 23 * MIN, peak: 512.4 } })).toBe(
    [
      'Slow products: back to normal',
      'Talad Shop, GET /products on production',
      'Above the limit from 25 Dec 07:02 to 25 Dec 07:25 UTC. Highest 512 ms.',
    ].join('\n'),
  )
})

test('something that ended before the system could check says in one message that it is back to normal', () => {
  const lines = text({ incident: { start: AT, end: AT + 23 * MIN, peak: 512.4 } }).split('\n')
  expect(lines[0]).toBe('Slow products: Response time above 300 ms')
  expect(lines).toContain('It is back to normal now.')
})

test('new errors are named, with a direct link when there is only one', () => {
  expect(text(newErrors(errorOf()), 'http://localhost:3000')).toBe(
    [
      'New ones: 1 new error',
      'Talad Shop, all routes',
      '• TypeError: boom, on production',
      'http://localhost:3000/errors/f0?project=talad-shop&environment=all',
    ].join('\n'),
  )
  const errors = Array.from({ length: 8 }, (_, i) => errorOf({ title: `E${i}`, fingerprint: `f${i}` }))
  const many = text(newErrors(...errors), 'http://localhost:3000')
  expect(many).toContain(
    '• E4, on production\nand 3 more\nhttp://localhost:3000/issues?project=talad-shop&environment=all',
  )
})

test('new errors of a rule about one environment say it once, for all of them', () => {
  const notice = newErrors(errorOf(), errorOf({ fingerprint: 'f1' }))
  const rule = { ...notice.rule!, environment: 'staging' }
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

test('a project named with digits only is still text when the web app reads it from the link', () => {
  const { url } = composeMessage(
    noticeOf({ project: { slug: '2026', name: '2026' } }),
    'http://localhost:3000',
  )
  expect(new URL(url!).searchParams.get('project')).toBe('"2026"')
})

test('a message to everyone ends with why this person gets it and where to turn it off', () => {
  const note = everyoneNote('Shop & Co', 'https://vittas.example.com')
  expect(toText(composeMessage(noticeOf(), undefined), note).split('\n').slice(-3)).toEqual([
    '',
    'This goes to everyone in Shop & Co. You can turn these emails off in your account.',
    'https://vittas.example.com/account',
  ])
})

test('an address that is down is named in the first line, with the reason and a link to the uptime page', () => {
  expect(text(DOWN, 'https://vittas.example.com')).toBe(
    [
      'Site: shop.example.com/health is down',
      'Talad Shop',
      'HTTP 503, since 25 Dec 07:02 UTC.',
      'catalog-api 2.4.0 on production was deployed before that, at 06:57.',
      'https://vittas.example.com/uptime?project=talad-shop',
    ].join('\n'),
  )
  const incident = { start: AT, end: AT + 23 * MIN, peak: 1 }
  expect(text({ ...DOWN, event: 'recovered', incident })).toBe(
    [
      'Site: shop.example.com/health is up again',
      'Talad Shop',
      'It was down from 25 Dec 07:02 to 25 Dec 07:25 UTC.',
    ].join('\n'),
  )
})
