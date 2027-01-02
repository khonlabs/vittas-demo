import { expect, spyOn, test } from 'bun:test'
import { Connection, type SignalName } from '../src/connection'

const UNREACHABLE = undefined

/** What one kind of data hears for longer than a restart of Vittas takes */
const forLong = (signal: SignalName, status: number | undefined) =>
  Array.from({ length: 3 }, (): [SignalName, number | undefined] => [signal, status])

/** What the developer reads when these answers come in, one after the other */
function warningsAfter(...answers: [signal: SignalName, status: number | undefined][]) {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const connection = new Connection('http://receiver')
    for (const [signal, status] of answers) connection.answered(signal, status)
    return warn.mock.calls.map(([message]) => String(message).replace('[vittas] ', ''))
  } finally {
    warn.mockRestore()
  }
}

test('a receiver that cannot be reached is reported once, and once more when it works again', () => {
  expect(
    warningsAfter(
      ...forLong('traces', UNREACHABLE),
      ['logs', UNREACHABLE],
      ['traces', UNREACHABLE],
      ['metrics', UNREACHABLE],
      ['logs', 200],
      ['traces', 200],
    ),
  ).toEqual([
    'Cannot send data to http://receiver. Check that Vittas is running and the address is right. Your app keeps working as usual.',
    'Sending data works again',
  ])
})

test('a wrong key is one problem for all data, and a receiver without logs is only a problem for logs', () => {
  expect(warningsAfter(['logs', 401], ['traces', 401])).toEqual([
    "The API key is wrong or has been revoked. Find the key on your project's Connect page.",
  ])
  expect(
    warningsAfter(['logs', 404], ['traces', 200], ['logs', 404], ...forLong('traces', UNREACHABLE)),
  ).toEqual([
    'http://receiver answered HTTP 404 instead of accepting logs',
    'Cannot send data to http://receiver. Check that Vittas is running and the address is right. Your app keeps working as usual.',
  ])
})

test('a batch that is refused is said once, and not for every kind of data and after each success', () => {
  const all = (status: number): [SignalName, number][] => [
    ['traces', status],
    ['logs', status],
    ['metrics', status],
  ]
  expect(warningsAfter(...[413, 200, 413, 200, 500, 400].flatMap(all))).toEqual([
    'http://receiver answered HTTP 413 instead of accepting traces',
    'http://receiver answered HTTP 500 instead of accepting traces',
    'http://receiver answered HTTP 400 instead of accepting traces',
  ])
})

test('an address that is missing for every kind of data is said once, and once more when it works again', () => {
  expect(
    warningsAfter(['traces', 404], ['logs', 404], ['traces', 404], ['traces', 200], ['logs', 200]),
  ).toEqual(['http://receiver answered HTTP 404 instead of accepting traces', 'Sending data works again'])
})

test('an app still waits for its last data after a batch was refused, because the next one can be fine', () => {
  const isAwayAfter = (status: number) => {
    const connection = new Connection('http://receiver')
    connection.answered('traces', status)
    return connection.isAway('traces')
  }
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const answers = [413, 500, 404, 401].map(isAwayAfter)
  warn.mockRestore()
  expect(answers).toEqual([false, false, true, true])
})

test('the end of a long outage says how much was lost', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const connection = new Connection('http://receiver')
    for (const [signal, status] of forLong('traces', UNREACHABLE)) connection.answered(signal, status)
    connection.dropped(1_200)
    connection.dropped(34)
    connection.answered('traces', 200)
    expect(warn.mock.calls.slice(1).map(([message]) => message)).toEqual([
      '[vittas] More data is waiting for http://receiver than the app should keep in memory, so new data is dropped for now',
      '[vittas] Sending data works again, and 1,234 steps, lines or numbers are lost',
    ])
  } finally {
    warn.mockRestore()
  }
})

test('a short restart of Vittas is not worth a word', () => {
  expect(
    warningsAfter(
      ['traces', UNREACHABLE],
      ['logs', UNREACHABLE],
      ['traces', 503],
      ['traces', 200],
      ['logs', 200],
    ),
  ).toEqual([])
})

test('a busy receiver, or a proxy in front of one that restarts, is not reported as one that is not running', () => {
  expect(warningsAfter(...forLong('traces', 503), ['logs', 521])).toEqual([
    'Vittas at http://receiver is busy or restarting. The data is kept and sent again until it gets through. Your app keeps working as usual.',
  ])
})
