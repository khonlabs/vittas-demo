/**
 * Measures what Vittas learns from messages that differ, on the messages of real code. Takes every `throw` of the packages
 * that Vittas installs, puts values into their messages, and lets each of them happen with several values.
 *
 *   bun run eval:learned
 */
import { join } from 'node:path'
import { joinedSets } from '../src/joined-sets'
import { learnedErrors } from '../src/learned-errors'
import { normalizeMessage } from '../src/message'
import { type Part, type Throw, thrownByPackages } from './thrown-messages'

const TIMES = 8

/** What no pattern can know is a value */
const VALUES = [
  ['green tea', 'oat milk', 'coffee', 'sticky rice', 'noodle soup', 'sugar', 'lime', 'honey'],
  ['Asia/Bangkok', 'Europe/Berlin', 'UTC', 'Mars/Olympus', 'Asia/Tokyo', 'Africa/Cairo', 'GMT', 'US/Pacific'],
  ['pending', 'paid', 'shipped', 'cancelled', 'refunded', 'draft', 'packed', 'on hold'],
  ['orders', 'customers', 'order_items', 'invoices', 'payments', 'coupons', 'users', 'sessions'],
  ['createdAt', 'email', 'quantity', 'shippingAddress', 'amount', 'currency', 'customerId', 'note'],
  [
    'application/json',
    'text/html',
    'image/png',
    'text/csv',
    'font/woff',
    'text/plain',
    'image/webp',
    'audio/mp4',
  ],
  ['ชาเย็น', 'กาแฟดำ', 'ข้าวผัด', 'ส้มตำ', 'ต้มยำกุ้ง', 'ผัดไทย', 'มะม่วง', 'ลอดช่อง'],
]
/** What other code says when it fails. Each one is a cause of its own, although the same line passes it on. */
const MESSAGES = [
  'timeout',
  'no stock',
  'card declined',
  'connection closed',
  'not found',
  'sql: no rows in result set',
  'duplicate key value violates unique constraint "users_email_key"',
  'unexpected end of JSON input',
  'permission denied',
  'context canceled',
  'invalid signature',
  'Request failed with status code 503',
  'EOF',
  'The operation was aborted',
  'rate limit exceeded',
  'customer has no address',
  'certificate has expired',
  'out of memory',
  'quota exceeded for project',
  'bucket does not exist',
]

type Said = { cause: string; fingerprint: string; message: string; line: number }

/** The different messages that one `throw` gives. The index chooses the kind of its values. */
function saidBy({ line, parts }: Throw, index: number): Said[] {
  const textOf = (part: Part, at: number, time: number) => {
    if (typeof part === 'object') return part.text
    // Another step through each list for every `throw`, so that not all of them see the same
    if (part === 'message') return MESSAGES[(index + time * 3) % MESSAGES.length]!
    return VALUES[(index + at) % VALUES.length]![(time + at) % TIMES]!
  }
  const said = Array.from({ length: TIMES }, (_, time) => {
    const message = normalizeMessage(parts.map((part, at) => textOf(part, at, time)).join(''))
    // Two that say the same in one function are one error for everybody who reads them
    return { cause: JSON.stringify(parts), fingerprint: message, message, line }
  })
  const passesOn = parts.includes('message')
  return unique(said).map((one, time) => (passesOn ? { ...one, cause: `${one.cause} ${time}` } : one))
}

/** Which messages of one place become one issue. Each of them has its own at first. */
function issuesAt(said: Said[]) {
  const sets = joinedSets<string>()
  for (const { message } of said) sets.join([message])
  for (const same of learnedErrors(said.map((one) => ({ ...one, version: '1.0.0', issueId: null }))))
    sets.join(same)
  return sets.all().map((messages) => said.filter(({ message }) => messages.includes(message)))
}

const pairs = (n: number) => (n * (n - 1)) / 2
const sum = (numbers: number[]) => numbers.reduce((total, n) => total + n, 0)
const byCause = (said: Said[]) => [...Map.groupBy(said, ({ cause }) => cause).values()]
const unique = (said: Said[]) => [...new Map(said.map((one) => [one.message, one])).values()]
const percent = (share: number) => `${(share * 100).toFixed(1)}%`

const thrown = await thrownByPackages(join(import.meta.dir, '../../..'))
const places = [
  ...Map.groupBy(
    thrown.map((one, index) => ({ place: `${one.file} ${one.fn} ${one.type}`, said: saidBy(one, index) })),
    ({ place }) => place,
  ).values(),
].map((own) => unique(own.flatMap(({ said }) => said)))

const perPlace = places.map(issuesAt)
const issues = perPlace.flat()
const joined = sum(issues.map(({ length }) => pairs(length)))
const right = sum(issues.flatMap(byCause).map(({ length }) => pairs(length)))
const mixed = perPlace.filter((own) => own.some((issue) => byCause(issue).length > 1))
const sizeOf = new Map(
  places.flatMap((said, at) => byCause(said).map((own) => [`${at} ${own[0]!.cause}`, own.length])),
)
const causes = [...sizeOf.values()].filter((size) => size > 1)
const whole = perPlace.flatMap((own, at) =>
  own
    .flatMap(byCause)
    .filter((said) => said.length > 1 && said.length === sizeOf.get(`${at} ${said[0]!.cause}`)),
)
console.log(
  `${thrown.length} throws at ${places.length} places. Those with a value in their message happen ${TIMES} times.\n`,
)
console.log('| Measure | Result |\n| --- | --- |')
console.log(`| Pairs of messages in one issue that have the same cause | ${percent(right / joined)} |`)
console.log(`| Places with an issue that mixes causes | ${mixed.length} |`)
console.log(`| Causes with values | ${causes.length} |`)
console.log(`| Those that become a single issue | ${percent(whole.length / causes.length)} |`)
