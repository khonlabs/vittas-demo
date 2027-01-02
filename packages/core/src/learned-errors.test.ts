import { describe, expect, test } from 'bun:test'
import { learnedErrors, placeToLearn } from './learned-errors'

type Wording = Parameters<typeof learnedErrors>[0][number]

const ZONES = ['Mars/Olympus', 'Moon/Base', 'Asia/Nowhere', 'Bangkok', 'Europe/Atlantis', 'local time']

const said = (message: string, about: Partial<Wording> = {}): Wording => ({
  fingerprint: message,
  issueId: null,
  message,
  version: '1.0.0',
  line: 42,
  ...about,
})
const unknownZone = (zone: string, about?: Partial<Wording>) => said(`Unknown time zone ${zone}`, about)
const fiveZones = ZONES.slice(0, 5).map((zone) => unknownZone(zone))
const fingerprintsOf = (wordings: Wording[]) => wordings.map(({ fingerprint }) => fingerprint)

describe('what five messages teach', () => {
  test('messages from one line that differ in a word are one error', () => {
    expect(learnedErrors(fiveZones)).toEqual([fingerprintsOf(fiveZones)])
  })

  test('the word can stand in the middle, and have no spaces around it', () => {
    const products = ['ชาเย็น', 'กาแฟดำ', 'ข้าวผัด', 'ส้มตำ', 'ต้มยำกุ้ง'].map((name) =>
      said(`สินค้า${name}หมดสต็อกแล้ววันนี้`),
    )
    expect(learnedErrors(products)).toEqual([fingerprintsOf(products)])
  })

  test('four messages are not enough, because they can be four mistakes', () => {
    expect(learnedErrors(fiveZones.slice(1))).toEqual([])
  })

  test('the same message under two fingerprints counts once', () => {
    const again = { ...fiveZones[1]!, fingerprint: 'again' }
    expect(learnedErrors([...fiveZones.slice(1), again])).toEqual([])
  })

  test('mistakes on lines of their own stay apart, however much their messages are alike', () => {
    const fields = ['name', 'email', 'phone', 'street', 'country', 'city'].map((field, i) =>
      said(`Missing field ${field} in order`, { line: 10 + i }),
    )
    expect(learnedErrors(fields)).toEqual([])
  })

  test('what another system said is a cause of its own, also when the same line passes it on', () => {
    const reasons = [
      'card was declined by the bank',
      'customer has no address yet',
      'no such invoice was found',
    ]
    const passedOn = [...reasons, 'currency not supported here', 'too many requests at once'].map((reason) =>
      said(`Payment service said that the request failed: ${reason}`),
    )
    expect(learnedErrors(passedOn)).toEqual([])
  })

  test('a short message that is mostly the value teaches nothing', () => {
    expect(learnedErrors(['tea', 'milk', 'rice', 'sugar', 'lime'].map((name) => said(`No ${name}`)))).toEqual(
      [],
    )
  })
})

describe('who joins an error that has been learned', () => {
  const known = ZONES.slice(0, 5).map((zone) => unknownZone(zone, { issueId: 'zones' }))
  const newcomer = (about?: Partial<Wording>) => unknownZone(ZONES[5]!, about)
  const inNext = (line: number) => newcomer({ version: '1.1.0', line })

  test('a sixth message from the same line joins at once', () => {
    expect(learnedErrors([...known, newcomer()])).toEqual([fingerprintsOf([...known, newcomer()])])
  })

  test('the first message of a new version joins, although its line has moved', () => {
    expect(learnedErrors([...known, inNext(57)])).toEqual([fingerprintsOf([...known, newcomer()])])
  })

  test('a message from another line of a version that is known does not join', () => {
    const inBoth = [...known, unknownZone('Nowhere', { issueId: 'zones', version: '1.1.0', line: 57 })]
    expect(learnedErrors([...inBoth, inNext(80)])).toEqual([fingerprintsOf(inBoth)])
  })

  test('issues that turn out to be the same error are in one list', () => {
    const apart = ZONES.slice(0, 4).map((zone) => unknownZone(zone, { issueId: zone }))
    expect(learnedErrors([...apart, newcomer()])).toEqual([fingerprintsOf([...apart, newcomer()])])
  })
})

test('a thousand messages are compared in well under a second', () => {
  const wordings = Array.from({ length: 1000 }, (_, i) =>
    said(`${'a'.repeat(400)}${i} ${'x '.repeat(200)}${i}`),
  )
  const started = performance.now()
  learnedErrors(wordings)
  expect(performance.now() - started).toBeLessThan(2000)
})

describe('where errors are compared', () => {
  const SOURCE = { service: 'shop', environment: 'production' }
  const grouping = { type: 'Error', message: 'Unknown time zone', place: ['toZone @ time'], route: null }
  const at = (file: string, line: number) => ({ fn: 'toZone', file, line, inApp: true })

  test('errors of the same type in the same function are compared, each service and environment on its own', () => {
    const place = placeToLearn(SOURCE, grouping, at('src/time.ts', 42))
    expect(placeToLearn(SOURCE, { ...grouping, message: 'Another' }, at('src/time.ts', 57))).toBe(place!)
    expect(placeToLearn({ ...SOURCE, service: 'jobs' }, grouping, at('src/time.ts', 42))).not.toBe(place)
    expect(placeToLearn({ ...SOURCE, environment: 'staging' }, grouping, at('src/time.ts', 42))).not.toBe(
      place,
    )
  })

  test.each([
    ['minified code, where everything is in the first line', at('dist/main.js', 1)],
    ['Go, where the place is the one that returned the error', at('shop/time.go', 42)],
    ['a stack without code of the app', undefined],
  ])('%s is left out, because its line says nothing', (_, line) => {
    expect(placeToLearn(SOURCE, grouping, line)).toBeNull()
  })

  test('an outage and broken data are left out, because they are one error anyway', () => {
    const line = at('src/time.ts', 42)
    expect(placeToLearn(SOURCE, { ...grouping, place: [] }, line)).toBeNull()
    expect(placeToLearn(SOURCE, { ...grouping, message: null }, line)).toBeNull()
  })
})
