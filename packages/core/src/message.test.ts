import { describe, expect, test } from 'bun:test'
import { normalizeMessage } from './message'

describe('normalizeMessage', () => {
  test.each([
    ['Payment ch_3Nk8s2 declined after 1200ms', 'Payment <id> declined after <num>ms'],
    ['Bank returned 503 for ref_fjhdrg', 'Bank returned <num> for <id>'],
    ['connect ECONNREFUSED 10.0.0.12:5432', 'connect ECONNREFUSED <ip>:5432'],
    ['User 0197b1a0-0000-7000-8000-000000000001 not found', 'User <uuid> not found'],
    ['Duplicate email somchai@example.com', 'Duplicate email <email>'],
    ['User "somchai" is not active', 'User <text> is not active'],
    ["ENOENT: no such file, open './uploads/a.png'", 'ENOENT: no such file, open <text>'],
    [
      'Unexpected token \'<\', "<html><bod"... is not valid JSON',
      'Unexpected token <text>, <text> is not valid JSON',
    ],
    ['Room taken from 2026-12-25 to 2026-12-28T10:00:00Z', 'Room taken from <date> to <date>'],
    [
      'GET https://api.example/v2/hotels/88?lang=th failed',
      'GET https://api.example/v2/hotels/<num><query> failed',
    ],
    ['Balance is ฿1,250.00', 'Balance is ฿<num>'],
    ['timeout of 3.5s exceeded', 'timeout of <num>s exceeded'],
    ['Balance is -12.50, allowed is -5', 'Balance is <num>, allowed is <num>'],
    ['User gRqqbW6ZAfZRTd_TU6cR_ has no key -kQzVbWxYt', 'User <id> has no key <id>'],
    ['connect ECONNREFUSED ::1:5432', 'connect ECONNREFUSED <ip>:5432'],
    ['address already in use :::3000', 'address already in use <ip>:3000'],
    ['dial tcp [fd00::12]:6379: refused', 'dial tcp [<ip>]:6379: refused'],
    ['2001:db8:85a3::8a2e:370:7c4f is blocked', '<ip> is blocked'],
    ['read tcp 10.0.0.5:51234->10.0.3.11:5432: EOF', 'read tcp <ip>-><ip>:5432: EOF'],
  ])('%s', (raw, normalized) => expect(normalizeMessage(raw)).toBe(normalized))

  test.each([
    ['column "user_name" does not exist'],
    ['duplicate key value violates unique constraint "users_email_key"'],
    ["Cannot read properties of undefined (reading 'discountRate')"],
    ["undefined is not an object (evaluating 'coupon.discountRate')"],
    ['The "path" argument must be of type string'],
    ["can't refresh access_token, user hasn't signed in with oauth2"],
    ['[{ "path": ["guests", "age"], "message": "Required" }]'],
    ['new row for relation "orders" violates check constraint "orders_total_check"'],
    ['Cannot invoke "shop.Room.price()" because "room" is null'],
    ['Call to undefined method Cafe::add'],
  ])('keeps names that come from the code: %s', (message) => expect(normalizeMessage(message)).toBe(message))

  const LOWER = 'abcdefghijklmnopqrstuvwxyz'
  const LETTERS = LOWER + LOWER.toUpperCase()
  const DIGITS = '0123456789'

  // Ids of letters only can't always be told from words. What is left here is for the worker to put together.
  test.each([
    ['nanoid', '', `${LETTERS}${DIGITS}_-`, 21, 30],
    ['nanoid with a prefix', 'usr_', `${LETTERS}${DIGITS}_-`, 21, 20],
    ['a short nanoid', '', `${LETTERS}${DIGITS}_-`, 10, 110],
    ['a short link', '', LETTERS + DIGITS, 8, 130],
    ['letters and digits with a prefix', 'ord_', LOWER + DIGITS, 8, 25],
    ['hexadecimal digits', '', `abcdef${DIGITS}`, 12, 10],
  ])('a thousand ids are hardly any different messages: %s', (_kind, prefix, alphabet, length, most) => {
    let seed = 11
    const character = () => alphabet[(seed = (seed * 48_271) % 2_147_483_647) % alphabet.length]
    const idOf = () => prefix + Array.from({ length }, character).join('')
    const messages = Array.from({ length: 1_000 }, () => `Payment failed for ${idOf()} after a retry`)
    expect(new Set(messages.map(normalizeMessage)).size).toBeLessThan(most)
  })

  test('names of code are not taken for ids, as shown by every name that the runtime has', () => {
    const seen = new Set<unknown>()
    const names = new Set<string>()
    const collect = (value: unknown) => {
      if (value === null || !['object', 'function'].includes(typeof value) || seen.has(value)) return
      seen.add(value)
      for (const [name, { value: inner }] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
        if (/^[a-z]{5,}$/i.test(name)) names.add(name)
        collect(inner)
      }
    }
    for (const name of ['http', 'http2', 'fs', 'crypto', 'stream', 'util', 'tls', 'sqlite'])
      collect(require(`node:${name}`))
    collect(globalThis)
    const wrong = [...names].filter((name) => normalizeMessage(name) !== name)
    expect(names.size).toBeGreaterThan(1_500)
    expect(wrong.length / names.size).toBeLessThan(0.001)
  })

  // Reading these again from every character takes seconds to minutes
  test.each(
    [
      'a',
      'a-',
      'a_',
      'a.',
      'a@',
      '@a.',
      '-',
      '1',
      '1.',
      '1-',
      '1:',
      '::',
      'a1:',
      '?',
      '/?"',
      "'",
      "'a",
      '"\n',
    ].concat(['index "', '" index ', '10.0.0.1:1->', '2026-01-01T', '0123abcd-', 'é1', 'aB', ' ', '{"a":1}']),
  )('100 KB of %j take no longer than their length', (piece) => {
    const text = piece.repeat(Math.ceil(100_000 / piece.length))
    const startedAt = performance.now()
    for (const message of [text, `/${text}`, `${text}!x1`, `{${text}`]) normalizeMessage(message)
    expect(performance.now() - startedAt).toBeLessThan(2_000)
  })
})
