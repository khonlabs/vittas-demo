import { describe, expect, test } from 'bun:test'
import { hideSecrets, withoutSecrets } from './secrets'

describe('secrets in the text of a log', () => {
  test.each([
    ['login with password=hunter2 failed', 'login with password=[Redacted] failed'],
    ['{"apiKey":"sk_live_1","plan":"pro"}', '{"apiKey":[Redacted],"plan":"pro"}'],
    ["{ dbPassword: 'a b c', port: 5432 }", '{ dbPassword: [Redacted], port: 5432 }'],
    ['Authorization: Bearer eyJhbGciOi.x.y sent', 'Authorization: [Redacted] sent'],
    ['GET /cb?token=abc&state=1', 'GET /cb?token=[Redacted]&state=1'],
    [
      'connecting to postgres://app:s3cret@db:5432/shop',
      'connecting to postgres://app:[Redacted]@db:5432/shop',
    ],
  ])('%s', (text, hidden) => {
    expect(hideSecrets(text)).toBe(hidden)
  })

  test.each([
    'order 42 was paid',
    'the token has expired',
    'used 512 tokens, tokens: 512',
    'listening on http://localhost:3000/orders',
  ])('leaves %s as it is', (text) => {
    expect(hideSecrets(text)).toBe(text)
  })
})

test('hides values that are named like a secret at any depth, and keeps the rest', () => {
  expect(
    withoutSecrets({
      user: { id: 7, passwordHash: 'x' },
      headers: { cookie: 'session=1', accept: 'text/html' },
      tokens: 512,
      list: ['secret=1'],
    }),
  ).toEqual({
    user: { id: 7, passwordHash: '[Redacted]' },
    headers: { cookie: '[Redacted]', accept: 'text/html' },
    tokens: 512,
    list: ['secret=[Redacted]'],
  })
})

test('an object that contains itself does not hang', () => {
  const order: Record<string, unknown> = { id: 1 }
  order.self = order
  expect(withoutSecrets(order)).toMatchObject({ id: 1, self: { id: 1 } })
})
