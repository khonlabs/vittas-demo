import { expect, test } from 'bun:test'
import { cleanText, hideSecrets } from './secrets'

/** What `console.log` makes of values that only JavaScript has */
test.each([
  ['cookies: [Object: null prototype] { sid: "1" }, id: 7', 'cookies: [Redacted], id: 7'],
  ["credentials: Credentials { key: 'x', inner: { a: ']' } }, id: 7", 'credentials: [Redacted], id: 7'],
  ['password: `it\'s "x"`, id: 7', 'password: [Redacted], id: 7'],
  ['privateKey: <Buffer 2d 2d 2d>, id: 7', 'privateKey: [Redacted], id: 7'],
  ['redis://:hunter2@cache:6379', 'redis://:[Redacted]@cache:6379'],
  ["token: 'cut in the mid", 'token: [Redacted]'],
])('%s', (text, hidden) => {
  expect(hideSecrets(text)).toBe(hidden)
})

/** Anyone can write these into the log of an app, by asking for a path */
test.each([
  'a',
  'a-',
  'token-',
  'token ',
  'token=',
  'token:"',
  'token=[',
  '://',
  '://a:',
  "'",
  '\\',
  'token=\\"',
  'token=[\\',
  'password: Bearer ',
])('a text of 1 MB made of %j takes no longer than its length', (part) => {
  const text = part.repeat(1_000_000 / part.length)
  const startedAt = performance.now()
  hideSecrets(text)
  expect(performance.now() - startedAt).toBeLessThan(500)
})

test('hiding a long value does not bring half of a later secret into the text that is kept', () => {
  const text = `token=${'x'.repeat(100)} password=${'hunter2'.repeat(9)} and more`
  expect(cleanText(text, 60)).toBe('token=[Redacted] password=[Redacted]')
})
