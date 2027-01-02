import { afterEach, beforeEach, expect, type Mock, spyOn, test } from 'bun:test'
import { Connection, type SignalName } from '../src/connection'
import { Outbox } from '../src/outbox'
import { targetOf } from '../src/transport'

const PORT = 20_000 + Math.floor(Math.random() * 10_000)
const URL = `http://127.0.0.1:${PORT}/v1/traces`

let warn: Mock<typeof console.warn>
beforeEach(() => void (warn = spyOn(console, 'warn').mockImplementation(() => {})))
afterEach(() => warn.mockRestore())

const warnings = () => warn.mock.calls.map(([message]) => String(message))

/** Keeps the bodies that it accepted, in order. Refuses with a status when `refuse` gives one, and otherwise answers when `ready` does. */
function startReceiver({
  refuse,
  retryAfter = '1',
  ready,
}: { refuse?: () => number | undefined; retryAfter?: string; ready?: Promise<unknown> } = {}) {
  const accepted: string[] = []
  const server = Bun.serve({
    port: PORT,
    async fetch(request) {
      const body = new TextDecoder().decode(Bun.gunzipSync(await request.arrayBuffer()))
      const status = refuse?.()
      if (status) return new Response(null, { status, headers: { 'retry-after': retryAfter } })
      await ready
      accepted.push(body)
      return Response.json({})
    },
  })
  return { accepted, stop: () => server.stop(true) }
}

const openOutbox = (connection = new Connection(URL), signal: SignalName = 'traces') =>
  new Outbox(signal, targetOf(signal, URL, 'key'), connection)
const bytes = (text: string) => () => new TextEncoder().encode(text)

test('waiting for data to be sent includes what is already on its way', async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  const receiver = startReceiver({ ready: promise })
  const outbox = openOutbox()
  outbox.post(1, bytes('first'))
  const flushed = outbox.flush().then(() => receiver.accepted.length)
  setTimeout(resolve, 50)
  expect(await flushed).toBe(1)
  await receiver.stop()
})

test('a restart of Vittas loses nothing, however long it takes, and the order stays', async () => {
  const outbox = openOutbox()
  outbox.post(1, bytes('while Vittas was away'))
  outbox.post(1, bytes('and a moment later'))
  await Bun.sleep(4_000)
  expect(outbox.isAway).toBe(true)
  const receiver = startReceiver()
  await outbox.flush()
  expect(receiver.accepted).toEqual(['while Vittas was away', 'and a moment later'])
  expect(warnings()).toEqual([
    expect.stringContaining('Check that Vittas is running'),
    '[vittas] Sending data works again',
  ])
  await receiver.stop()
}, 30_000)

test('data that Vittas is too busy for is sent again, and data that it refuses is not', async () => {
  // Cloudflare answers 521 when the server behind it does not
  const answers = [503, 521, undefined, 400, undefined]
  const receiver = startReceiver({ refuse: () => answers.shift() })
  const outbox = openOutbox()
  for (const text of ['busy', 'refused', 'fine']) outbox.post(1, bytes(text))
  await outbox.flush()
  expect(receiver.accepted).toEqual(['busy', 'fine'])
  await receiver.stop()
}, 30_000)

test('a proxy that limits requests is left alone for as long as it asks', async () => {
  const asked: number[] = []
  const receiver = startReceiver({
    retryAfter: '3',
    refuse: () => (asked.push(performance.now()) === 1 ? 429 : undefined),
  })
  const outbox = openOutbox()
  outbox.post(1, bytes('patient'))
  await outbox.flush()
  expect(receiver.accepted).toEqual(['patient'])
  expect(asked[1]! - asked[0]!).toBeGreaterThan(2_900)
  await receiver.stop()
}, 30_000)

test('while Vittas is away only one kind of data asks for it, and all of them arrive when it is back', async () => {
  let asked = 0
  let status: number | undefined = 503
  const receiver = startReceiver({
    refuse: () => {
      asked++
      return status
    },
  })
  const connection = new Connection(URL)
  const signals: SignalName[] = ['traces', 'logs', 'metrics']
  const outboxes = signals.map((signal) => openOutbox(connection, signal))
  for (const [index, outbox] of outboxes.entries()) outbox.post(1, bytes(signals[index]!))
  await Bun.sleep(2_000)
  // Each of them once, then one of them a second later
  expect(asked).toBe(4)
  status = undefined
  await Promise.all(outboxes.map((outbox) => outbox.flush()))
  expect(receiver.accepted.toSorted()).toEqual(['logs', 'metrics', 'traces'])
  await receiver.stop()
}, 30_000)

test('what waits for a receiver that never answers has a limit, and reaching it is said once', () => {
  const outbox = openOutbox()
  // Random bytes don't get smaller
  const sixMegabytes = () =>
    Buffer.concat(Array.from({ length: 96 }, () => crypto.getRandomValues(Buffer.alloc(65_536))))
  let made = 0
  for (let i = 0; i < 6; i++)
    outbox.post(1, () => {
      made++
      return sixMegabytes()
    })
  expect(made).toBe(3)
  expect(warnings()).toEqual([expect.stringContaining('new data is dropped for now')])
})
