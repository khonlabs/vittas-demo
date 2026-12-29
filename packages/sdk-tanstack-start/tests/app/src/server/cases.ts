import { createMiddleware, createServerFn } from '@tanstack/react-start'
import { setResponseStatus } from '@tanstack/react-start/server'
import { z } from 'zod'
import { getOrder } from './orders'

/** Everything a server function can do besides returning a value. Each one is its own case, called by its name. */

const recovering = createMiddleware({ type: 'function' }).server(async function recover({ next }) {
  try {
    return await next()
  } catch {
    return next()
  }
})

const refusing = createMiddleware({ type: 'function' }).server(async function requireAdmin() {
  setResponseStatus(403)
  throw new Error('Only for admins')
})

let attempts = 0

const returnsNothing = createServerFn().handler(() => {})
const throwsNothing = createServerFn().handler(() => {
  throw undefined
})
const throwsText = createServerFn().handler(() => {
  throw 'Just a text'
})
const throwsResponse = createServerFn().handler(() => {
  throw new Response('Not for you', { status: 418 })
})
const returnsResponse = createServerFn().handler(
  () => new Response('As it is', { headers: { 'x-own': 'yes' } }),
)
const yields = createServerFn().handler(async function* () {
  yield 'first'
  yield 'second'
})
const streams = createServerFn().handler(
  () =>
    new ReadableStream({
      start(controller) {
        controller.enqueue('first')
        controller.close()
      },
    }),
)
const setsStatus = createServerFn().handler(() => {
  setResponseStatus(404)
  throw new Error('No such order')
})
const isRefused = createServerFn()
  .middleware([refusing])
  .handler(() => 'never')
const isRecovered = createServerFn()
  .middleware([recovering])
  .handler(() => {
    attempts += 1
    if (attempts % 2) throw new Error('Only the second try works')
    return 'done'
  })
const catches = createServerFn().handler(async () => {
  const missing = await getOrder({ data: { id: 500 } }).catch(() => undefined)
  return { missing: missing === undefined }
})
/** Nobody waits for these, and request middleware is still at work when they end */
const succeedsAlone = createServerFn().handler(() => {
  void getOrder({ data: { id: 500 } }).catch(() => {})
  return 'fine'
})
const failsAlone = createServerFn().handler(() => {
  void getOrder({ data: { id: 7 } })
  throw new Error('The real failure')
})
const throwsOddMessage = createServerFn().handler(() => {
  throw Object.assign(new Error(), { message: 42 })
})
const throwsProxy = createServerFn().handler(() => {
  throw new Proxy(new Error('Hidden'), {
    get(error, field) {
      if (field === 'message') return error.message
      throw new Error(`Nobody may read ${String(field)}`)
    },
  })
})
const readsForm = createServerFn({ method: 'POST' })
  .validator((form: FormData) => {
    const name = form.get('name')
    if (typeof name !== 'string') throw new Error('No name was given')
    return { name }
  })
  .handler(({ data }) => `Hello ${data.name}`)
/** What each kind of validator does with input that it does not accept */
const Amount = z.object({ amount: z.number() })
const checking = createMiddleware({ type: 'function' }).validator(Amount)
const checksInMiddleware = createServerFn()
  .middleware([checking])
  .handler(() => 'never')
const parsesItself = createServerFn()
  .validator((input: unknown) => Amount.parse(input))
  .handler(() => 'never')
const quotesInput = createServerFn()
  .validator({
    '~standard': {
      validate: (input: unknown) => ({ issues: [{ message: `Not accepted: ${JSON.stringify(input)}` }] }),
    },
  })
  .handler(() => 'never')
const breaksWhileChecking = createServerFn()
  .validator((): string => {
    throw new Error('The list of countries is gone')
  })
  .handler(() => 'never')
/** The caller sent nothing wrong here */
const asksWrongly = createServerFn().handler(() => getOrder({ data: { id: 5_000 } }))

export const cases = {
  returnsNothing,
  throwsNothing,
  throwsText,
  throwsResponse,
  returnsResponse,
  yields,
  streams,
  setsStatus,
  isRefused,
  isRecovered,
  catches,
  succeedsAlone,
  failsAlone,
  throwsOddMessage,
  throwsProxy,
  readsForm,
  checksInMiddleware,
  parsesItself,
  quotesInput,
  breaksWhileChecking,
  asksWrongly,
}
