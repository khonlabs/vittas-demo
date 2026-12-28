import { expect, test } from 'bun:test'
import { cleanLogged } from './logged-value'

const clean = (value: unknown, maxLength = 1_000) => cleanLogged(value, maxLength).value

test('hides values that are named like a secret at any depth, and keeps the rest', () => {
  expect(
    clean({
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
  expect(clean(order)).toMatchObject({ id: 1, self: { id: 1 } })
})

test('a large object is cut to the first values that fit, and says how long they are', () => {
  const lines = Array.from({ length: 10_000 }, (_, id) => ({ id, name: 'Coffee beans' }))
  const { value, length } = cleanLogged({ customer: 'Ada', lines, note: 'last' }, 500)
  const text = JSON.stringify(value)
  expect(text).toStartWith('{"customer":"Ada","lines":[{"id":0,"name":"Coffee beans"},')
  expect(text).not.toContain('last')
  expect(text.length).toBeLessThan(1_000)
  expect(length).toBeWithin(450, 550)
})
