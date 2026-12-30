import { expect, test } from 'bun:test'
import { cleanErrorMessage, cleanStack } from './error-text'

test('a refused value that was too long to keep whole is hidden to the end', () => {
  const row = 'ada@example.com '.repeat(5_000)
  expect(cleanErrorMessage(`invalid input syntax for type integer: "${row}"`)).toBe(
    'invalid input syntax for type integer: "?"',
  )
})

test('secrets in the message of an error are hidden', () => {
  expect(cleanErrorMessage('connect postgres://app:hunter2@db/shop failed')).toBe(
    'connect postgres://app:[Redacted]@db/shop failed',
  )
})

test.each([
  [`Unexpected token 'h', "hunter2 is" is not valid JSON`, 'Unexpected token ? is not valid JSON'],
  [`Unexpected token 'h', ..."{"a": hunter2 i"... is not valid JSON`, 'Unexpected token ? is not valid JSON'],
  ['JSON Parse error: Unexpected identifier "hunter2"', 'JSON Parse error: Unexpected identifier "?"'],
])('the piece of a body in %j is hidden', (message, clean) => {
  expect(cleanErrorMessage(message)).toBe(clean)
})

test.each([
  [
    `ERR unknown command 'HSETT', with args beginning with: 'user:42' 'hunter2'`,
    `ERR unknown command 'HSETT'`,
  ],
  [
    'Given parameter age is invalid. Value ("hunter2 (old)") cannot be parsed into number.',
    'Given parameter age is invalid. Value (?) cannot be parsed into number.',
  ],
])('what the caller sent is hidden in %j', (message, clean) => {
  expect(cleanErrorMessage(message)).toBe(clean)
})

test('the parameter that Express could not read is hidden', () => {
  expect(cleanErrorMessage("Failed to decode param 'hunter2%'")).toBe("Failed to decode param '?'")
})

test('a stack keeps its lines of code, and only the message of the first error', () => {
  const stack = [
    'Error: Failed query: insert into users values ($1)',
    'params: ada@example.com',
    '    at insert (/app/db.ts:4:2)',
    'caused by: PostgresError: Key (email)=(ada@example.com) already exists.',
    '    at query (/app/pg.ts:9:1)',
  ].join('\n')
  expect(cleanStack(stack).split('\n')).toEqual([
    'Error: Failed query: insert into users values ($1)',
    '    at insert (/app/db.ts:4:2)',
    '    at query (/app/pg.ts:9:1)',
  ])
})

test.each([
  "Duplicate entry '",
  'invalid input syntax for ',
  '\n ',
  'out of range: "',
  'value "',
  'Value ',
  'for column "',
  'key violation: "',
  `Unexpected token 'h', "`,
])('a message of 1 MB made of %j takes no longer than its length', (part) => {
  const text = part.repeat(1_000_000 / part.length)
  const startedAt = performance.now()
  cleanErrorMessage(text)
  cleanStack(text)
  expect(performance.now() - startedAt).toBeLessThan(500)
})
