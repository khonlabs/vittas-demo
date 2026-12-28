import { afterAll, expect, test } from 'bun:test'
import { startStep, traceJob, traceService } from '../src'
import { traceFunction } from '../src/wrap-function'
import { recordSpans } from './recorder'

const recorder = recordSpans()
afterAll(recorder.stop)

const names = async (run: () => unknown) => (await recorder.inRequest(run)).map((span) => span.name)
const slow = () => Bun.sleep(3)

/** Sends a request on its own, as a library does, and returns a Promise that is not made by an `async` function */
function sendMail() {
  const step = startStep({ name: 'POST mail', layer: 'external', native: 'test' })
  return slow().then(() => step?.end())
}

test('a Promise that a library has extended stays the same object', async () => {
  const query = Object.assign(slow(), { cancel: () => 'cancelled' })
  const db = traceService({ find: () => query }, 'db')
  await recorder.inRequest(async () => {
    expect(db.find().cancel()).toBe('cancelled')
    await query
  })
})

test('a query that nobody waits for is not run, and one that the app waits for is measured', async () => {
  const run: string[] = []
  /** The way postgres.js and `Bun.sql` work: the query starts when someone waits for it */
  class Query extends Promise<string> {
    readonly #answer: (rows: string) => void
    readonly #sql: string
    static override get [Symbol.species]() {
      return Promise
    }
    constructor(sql: string) {
      let answer = (_: string) => {}
      super((resolve) => {
        answer = resolve
      })
      this.#answer = answer
      this.#sql = sql
    }
    // eslint-disable-next-line unicorn/no-thenable -- the libraries do this too
    override then<A, B>(...listeners: Parameters<Promise<string>['then']>) {
      run.push(this.#sql)
      setTimeout(() => this.#answer('rows'), 3)
      return super.then(...listeners) as Promise<A | B>
    }
  }
  const orders = traceService(
    { onlyPaid: () => new Query('paid = true'), list: () => new Query('select * from orders') },
    'orders',
  )
  const seen = await names(async () => {
    void orders.onlyPaid()
    expect(await orders.list()).toBe('rows')
  })
  expect(run).toEqual(['select * from orders'])
  expect(seen).toEqual(['orders.list'])
})

test('what the app does with the answer of a query is not part of the query', async () => {
  const query = {
    // eslint-disable-next-line unicorn/no-thenable -- the way Knex works
    then: (...listeners: Parameters<Promise<string>['then']>) =>
      slow()
        .then(() => 'rows')
        .then(...listeners),
  }
  const db = traceService({ find: () => query }, 'db')
  const spans = await recorder.inRequest(() => db.find().then(sendMail))
  const [find, mail] = spans
  expect(spans.map((span) => span.name)).toEqual(['db.find', 'POST mail'])
  expect(mail!.parentSpanContext).toEqual(find!.parentSpanContext)
})

test('functions that wait for the same Promise go on in the order in which they asked', async () => {
  const users = traceService(
    { load: () => slow().then(() => 'Ada'), loadNow: () => Promise.resolve('Ada') },
    'users',
  )
  await recorder.inRequest(async () => {
    for (const loading of [users.load(), users.loadNow()]) {
      const order: string[] = []
      void loading.then(() => order.push('first'))
      void loading.finally(() => order.push('second'))
      await loading
      order.push('third')
      expect(order).toEqual(['first', 'second', 'third'])
    }
  })
})

test('a Promise that the app keeps is measured for everyone who got it before it settled', async () => {
  let connecting: Promise<unknown> | undefined
  const failure = new Error('refused')
  const pool = traceService(
    { connect: () => (connecting ??= slow().then(() => Promise.reject(failure))) },
    'pool',
  )
  const app = traceService(
    {
      async start() {
        const calls = [pool.connect(), pool.connect()]
        expect(calls[0]).toBe(calls[1]!)
        const first = calls[0]!.catch((error: unknown) => error)
        expect(await Promise.all([first, pool.connect().catch((error: unknown) => error)])).toEqual([
          failure,
          failure,
        ])
        // Known by now, so nobody has to wait for it
        expect(pool.connect()).toBe(calls[0]!)
      },
    },
    'app',
  )
  const spans = await recorder.inRequest(app.start)
  const connected = spans.filter(({ name }) => name === 'pool.connect')
  expect(connected.map(({ status }) => status.message)).toEqual(Array.from({ length: 4 }, () => 'refused'))
})

test('a call that returns what settles only when the app stops ends with the step around it', async () => {
  const stopping = Promise.withResolvers<void>()
  const app = traceService({ whenStopped: () => stopping.promise }, 'app')
  const orders = traceService(
    {
      async create() {
        void app.whenStopped()
        await slow()
      },
    },
    'orders',
  )
  // Somebody waits for it, so every later call returns something that is in use
  void recorder.inRequest(() => app.whenStopped())
  await Bun.sleep(1)
  expect(await names(orders.create)).toEqual(['orders.create'])
  stopping.resolve()
  await Bun.sleep(1)
  // Only the call that somebody waited for took long
  expect(recorder.spans().filter(({ name }) => name === 'app.whenStopped')).toHaveLength(1)
})

test('work that nobody waits for has a parent that is sent', async () => {
  const mails = traceService({ send: sendMail, welcome: (): Promise<void> => mails.send() }, 'mails')
  const orders = traceService(
    {
      async create() {
        void mails.welcome()
        await slow()
      },
      later: () => void setTimeout(() => void mails.send(), 1),
    },
    'orders',
  )
  for (const run of [
    () => orders.create(),
    () => mails.welcome().then(() => {}),
    () => void mails.welcome(),
    orders.later,
  ]) {
    const request = recorder.inRequest(run)
    await Bun.sleep(15)
    await request
    const spans = recorder.spans()
    const ids = spans.map((span) => span.spanContext().spanId)
    expect(spans.map((span) => span.name)).toContain('POST mail')
    for (const { name, parentSpanContext } of spans)
      if (name !== 'request') expect(ids).toContain(parentSpanContext!.spanId)
  }
})

test('a job that runs as long as the app does not remember every call that it never waits for', async () => {
  const push = traceFunction(
    () => Promise.resolve(),
    () => startStep({ name: 'push', layer: 'provider', native: 'test' }),
  )
  const consume = traceJob('consume', () => {
    for (let call = 1; call <= 1_002; call++) void push()
    expect(recorder.spans()).toHaveLength(2)
  })
  await recorder.inRequest(consume)
  expect(recorder.spans().filter((span) => span.name === 'push')).toHaveLength(1_002)
})

test('an object with a `then` that refuses changes works as before', async () => {
  const refuse = () => {
    throw new TypeError('read only')
  }
  // eslint-disable-next-line unicorn/no-thenable -- a query as others give it to the app
  const query = { sql: 'select 1', then: (answer: (rows: string) => void) => answer('rows') }
  const db = traceService({ find: () => new Proxy(query, { defineProperty: refuse, set: refuse }) }, 'db')
  await recorder.inRequest(async () => {
    expect(db.find().sql).toBe('select 1')
    expect(await db.find()).toBe('rows')
  })
})
