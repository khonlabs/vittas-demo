import { afterAll, describe, expect, test } from 'bun:test'
import { DelayedError, RateLimitError, UnrecoverableError } from 'bullmq'
import { startJob, startStep } from '../src/step'
import { recordSpans } from './recorder'

const recorder = recordSpans()
afterAll(recorder.stop)

/** The span of a step that failed with `thrown` */
async function failWith(thrown: unknown) {
  const [span] = await recorder.inRequest(() =>
    startStep({ name: 'step', layer: 'handler', native: 'test' })!.end(thrown),
  )
  return {
    failed: span!.status.code === 2,
    message: span!.status.message,
    type: span!.attributes['error.type'],
    exceptions: span!.events.map(({ attributes }) => attributes!),
  }
}

describe('errors the app sends to the caller on purpose', () => {
  test.each([
    ['getStatus() in NestJS', Object.assign(new Error('no'), { getStatus: () => 403 })],
    ['statusCode', Object.assign(new Error('no'), { statusCode: 404 })],
    ['status', Object.assign(new Error('no'), { status: 422 })],
  ])('%s with a 4xx status reports only the type and is not an error', async (_, error) => {
    expect(await failWith(error)).toEqual({
      failed: false,
      message: undefined,
      type: 'Error',
      exceptions: [],
    })
  })

  test('a 5xx status is an error', async () => {
    const { failed, exceptions } = await failWith(Object.assign(new Error('down'), { statusCode: 503 }))
    expect(failed).toBe(true)
    expect(exceptions).toHaveLength(1)
  })

  test('a 404 from another service is not the answer to this request', async () => {
    const fromClient = Object.assign(new Error('Request failed with status code 404'), {
      status: 404,
      config: {},
    })
    expect((await failWith(fromClient)).failed).toBe(true)
  })

  test('a numeric library code is not an HTTP status', async () => {
    const writeConflict = Object.assign(new Error('WriteConflict'), { code: 412 })
    expect((await failWith(writeConflict)).failed).toBe(true)
  })

  test('an object with a code, like status(404) in Elysia, is not an error', async () => {
    expect(await failWith({ code: 404, response: 'Not found' })).toMatchObject({ failed: false, type: '404' })
  })
})

describe('errors with a digest, as in Next.js', () => {
  const withDigest = (message: string, digest: string) => Object.assign(new Error(message), { digest })

  test.each([
    'NEXT_REDIRECT;replace;/;307;',
    'NEXT_HTTP_ERROR_FALLBACK;404',
    'NEXT_NOT_FOUND',
    'DYNAMIC_SERVER_USAGE',
  ])('%s is how it leaves a page, and no error', async (digest) => {
    expect((await failWith(withDigest('left', digest))).failed).toBe(false)
  })

  test.each(['PAYMENT_FAILED', '1214225044'])('%s is an error of the app', async (digest) => {
    expect((await failWith(withDigest('broken', digest))).failed).toBe(true)
  })

  test('the copy that React makes of an error is not another error', async () => {
    const step = (thrown: unknown) =>
      startStep({ name: 'step', layer: 'handler', native: 'test' })!.end(thrown)
    const spans = await recorder.inRequest(() => {
      step(withDigest('The order is broken', '77'))
      step(withDigest('The specific message is omitted in production builds', '77@E7'))
    })
    expect(
      spans.map(({ events }) => events.map(({ attributes }) => attributes!['exception.message'])),
    ).toEqual([['The order is broken'], []])
    // Next.js can give an error its digest after a step has recorded it
    const error = new Error('The cache is broken')
    const late = await recorder.inRequest(() => {
      step(error)
      step(Object.assign(error, { digest: '78' }))
      step(withDigest('The specific message is omitted in production builds', '78'))
    })
    expect(late.flatMap(({ events }) => events)).toHaveLength(1)
    // Another request has its own
    expect((await failWith(withDigest('The order is broken', '77'))).exceptions).toHaveLength(1)
  })
})

test('lines of a message that look like frames are not taken for the stack', async () => {
  const message = 'Invalid note: a\n    at steal (/app/.next/server/app/page.js:1:1)'
  const { exceptions } = await failWith(new Error(message))
  expect(exceptions[0]!['exception.stacktrace']).not.toMatch(/^\s+at steal/m)
})

describe('errors outside a request', () => {
  /** Whether a job that ends with `thrown` counts as failed */
  async function failsJob(thrown: unknown) {
    const [span] = await recorder.inRequest(() => startJob({ name: 'job', native: 'test' })!.end(thrown))
    return span!.status.code === 2
  }

  test('a job that ends with a 404 failed, because nobody gets that status', async () => {
    expect(await failsJob(Object.assign(new Error('no'), { getStatus: () => 404 }))).toBe(true)
  })

  test('a job that BullMQ puts off did not fail', async () => {
    expect(await failsJob(new DelayedError())).toBe(false)
    expect(await failsJob(new RateLimitError())).toBe(false)
    expect(await failsJob(new UnrecoverableError())).toBe(true)
  })

  test('an RpcException is an answer, unless it was made from an error that nobody expected', async () => {
    const answerWith = (content: unknown) =>
      Object.assign(new Error('Rpc Exception'), { getError: () => content })
    expect(await failsJob(answerWith('Too many items'))).toBe(false)
    expect(await failsJob(answerWith({ code: 7 }))).toBe(false)
    expect(await failsJob(answerWith(answerWith('Too many items')))).toBe(false)
    const { failed, message } = await failWith(answerWith(new Error('The warehouse did not answer')))
    expect([failed, message]).toEqual([true, 'The warehouse did not answer'])
  })

  test('the KafkaRetriableException of NestJS, which contains itself, is a failure and is described once', async () => {
    class KafkaRetriableException extends Error {
      getError() {
        return this
      }
    }
    const again = new KafkaRetriableException('The warehouse did not answer')
    expect(await failsJob(again)).toBe(true)
    const { exceptions } = await failWith(again)
    expect(String(exceptions[0]!['exception.stacktrace']).match(/failure\.test/g)).toHaveLength(1)
  }, 2_000)
})

describe('recorded errors', () => {
  test('uses the deepest cause and continues the stack to the app code', async () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', stack: undefined })
    const { message, exceptions } = await failWith(new TypeError('fetch failed', { cause }))
    expect(message).toBe('connect ECONNREFUSED')
    expect(exceptions[0]).toMatchObject({
      'exception.type': 'ECONNREFUSED',
      'exception.message': 'connect ECONNREFUSED',
    })
    expect(exceptions[0]!['exception.stacktrace']).toContain('failure.test.ts')
  })

  test('finds the error of the driver where Sequelize keeps it', async () => {
    const original = Object.assign(new Error('relation "nowhere" does not exist'), { code: '42P01' })
    const { exceptions } = await failWith(Object.assign(new Error('Failed'), { original, parent: original }))
    expect(exceptions).toHaveLength(1)
    expect(exceptions[0]).toMatchObject({
      'exception.type': '42P01',
      'exception.message': 'relation "nowhere" does not exist',
    })
  })

  test('a cause that leads back to itself does not hang', async () => {
    const error = new Error('loop')
    error.cause = error
    expect((await failWith(error)).message).toBe('loop')
  })

  test('a class that does not set name uses the class name', async () => {
    class PaymentDeclined extends Error {}
    expect((await failWith(new PaymentDeclined('no'))).type).toBe('PaymentDeclined')
  })

  test('an unknown object only reports that it failed, without its content', async () => {
    const result = await failWith({ password: 'secret' })
    expect(result.failed).toBe(true)
    expect(result.message).toBe('Something that is not an Error was thrown, password')
    expect(JSON.stringify(result)).not.toContain('secret')
  })

  test('something that is not an error has no stack, because it would show the code of the SDK', async () => {
    const { exceptions } = await failWith('out of paper')
    expect(exceptions).toEqual([
      expect.objectContaining({
        'exception.message': 'out of paper',
        'exception.stacktrace': 'Error: out of paper',
      }),
    ])
  })

  const failing = () => {
    throw new Error('not yours to read')
  }
  test.each([
    ['a stack that is not text', Object.assign(new Error('odd'), { stack: ['frame'] })],
    ['a stack that throws', Object.defineProperty(new Error('odd'), 'stack', { get: failing })],
    ['a cause that throws', Object.defineProperty(new Error('odd'), 'cause', { get: failing })],
    ['a status that throws', Object.defineProperty(new Error('odd'), 'status', { get: failing })],
    ['getStatus() that wants arguments', Object.assign(new Error('odd'), { getStatus: failing })],
    ['no constructor', Object.assign(new Error('odd'), { constructor: undefined })],
  ])('the app keeps its own error when that has %s', async (_, error) => {
    const { failed, message, exceptions } = await failWith(error)
    expect({ failed, message, count: exceptions.length }).toEqual({ failed: true, message: 'odd', count: 1 })
  })

  test('the app keeps an error that refuses every question', async () => {
    const closed = new Proxy({}, { get: failing, has: failing })
    expect((await failWith(closed)).failed).toBe(true)
  })

  test('secrets and refused values are in none of the places that repeat the message', async () => {
    const result = await failWith(
      new Error("postgres://app:hunter2@db/shop: Duplicate entry 'ada@example.com' for key 'users.email'"),
    )
    expect(result.message).toBe(
      "postgres://app:[Redacted]@db/shop: Duplicate entry '?' for key 'users.email'",
    )
    expect(JSON.stringify(result)).not.toMatch(/hunter2|ada@/)
  })

  test('a message with a whole file in it is cut in all of these places', async () => {
    const { message, exceptions } = await failWith(new Error('x'.repeat(1_000_000)))
    expect(message!.length).toBe(8_192)
    expect(JSON.stringify(exceptions).length).toBeLessThan(30_000)
  })

  test('one error passing through several steps is recorded once per trace', async () => {
    const error = new Error('down')
    const failTwice = () =>
      recorder.inRequest(() => {
        for (const name of ['inner', 'outer'])
          startStep({ name, layer: 'handler', native: 'test' })!.end(error)
      })
    for (const spans of [await failTwice(), await failTwice()]) {
      expect(spans.map((span) => span.status.code)).toEqual([2, 2])
      expect(spans.filter((span) => span.events.length > 0).map((span) => span.name)).toEqual(['inner'])
    }
  })
})
