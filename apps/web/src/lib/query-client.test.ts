import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { environmentManager, MutationObserver, type QueryClient, QueryObserver } from '@tanstack/react-query'
import { ApiError } from './api-error'
import { behindSince, createQueryClient, readEvery, readMissing } from './query-client'

let client: QueryClient
let close: () => void
/** What the server knows, and how many times an open page asked for it */
let saved: string
let reads: number
let isAway: boolean

beforeEach(async () => {
  client = createQueryClient()
  saved = 'before'
  reads = 0
  isAway = false
  const page = new QueryObserver(client, {
    queryKey: ['page'],
    queryFn: () => {
      reads++
      if (isAway) throw new ApiError(0)
      return saved
    },
    // The second try would come after a second
    retry: false,
  })
  close = page.subscribe(() => {})
  await client.ensureQueryData({ queryKey: ['page'] })
})

afterEach(() => {
  jest.useRealTimers()
  environmentManager.setIsServer(() => true)
  Reflect.deleteProperty(globalThis, 'window')
  close()
  client.clear()
})

const save = async () => {
  saved = 'after'
}

test('A change is on every open page by the time it counts as saved', async () => {
  await new MutationObserver(client, { mutationFn: save }).mutate()
  expect(client.getQueryData<string>(['page'])).toBe('after')
})

test('A refused change also reads the open pages again, because someone else may have changed them', async () => {
  const refused = new MutationObserver(client, {
    mutationFn: async () => {
      saved = 'changed by someone else'
      throw new ApiError(409)
    },
  })
  await refused.mutate().catch(() => {})
  expect(client.getQueryData<string>(['page'])).toBe('changed by someone else')
  expect(reads).toBe(2)
})

test('A change that no page shows reads nothing again', async () => {
  await new MutationObserver(client, { mutationFn: save, meta: { refresh: false } }).mutate()
  expect(reads).toBe(1)
})

test('Something that does not exist is asked for once', async () => {
  let asked = 0
  const queryFn = () => {
    asked++
    throw new ApiError(404)
  }
  await client.fetchQuery({ queryKey: ['missing'], queryFn }).catch(() => {})
  expect(asked).toBe(1)
})

test('A page that could not be read tries again until it can, also when it never reads on its own', async () => {
  jest.useFakeTimers()
  environmentManager.setIsServer(() => false)
  await client.refetchQueries({ queryKey: ['page'] })
  jest.advanceTimersByTime(60_000)
  expect(reads).toBe(2)

  isAway = true
  await client.refetchQueries({ queryKey: ['page'] })
  expect(client.getQueryState(['page'])).toMatchObject({ data: 'before', status: 'error' })
  isAway = false
  jest.advanceTimersByTime(30_000)
  expect(reads).toBe(4)
})

test('A page that reads on its own asks sooner after it failed, and never later than it would anyway', () => {
  const MINUTE = 60_000
  const after = (error: Error | null, data?: string) => ({ state: { data, error } })
  const away = new ApiError(0)
  expect(readEvery(() => 5 * MINUTE)(after(null, 'before'))).toBe(5 * MINUTE)
  expect(readEvery(() => 5 * MINUTE)(after(away, 'before'))).toBeLessThan(MINUTE)
  expect(readEvery(() => 2000)(after(away, 'before'))).toBe(2000)
  // A fixed range never reads on its own
  expect(readEvery(() => false)(after(null, 'before'))).toBeFalse()
  expect(readEvery(() => false)(after(away, 'before'))).toBeLessThan(MINUTE)
  // Nothing to show, and the answer is final
  expect(readEvery(() => false)(after(new ApiError(404)))).toBeFalse()
})

test('What is on the page is from before while reading it again fails, until it works', async () => {
  expect(behindSince(client)).toBeNull()
  const readAt = client.getQueryState(['page'])?.dataUpdatedAt
  isAway = true
  await client.refetchQueries({ queryKey: ['page'] })
  expect(behindSince(client)).toBe(readAt!)
  // Still true while it tries again
  const again = client.refetchQueries({ queryKey: ['page'] })
  expect(behindSince(client)).toBe(readAt!)
  await again
  isAway = false
  await client.refetchQueries({ queryKey: ['page'] })
  expect(behindSince(client)).toBeNull()
})

test('A page that could not open is ready once the server has answered what it was missing', async () => {
  let isBack = false
  const queryFn = () => {
    if (!isBack) throw new ApiError(0)
    return 'here'
  }
  await client.fetchQuery({ queryKey: ['missing'], queryFn, retry: false }).catch(() => {})
  expect(await readMissing(client)).toBeFalse()
  isBack = true
  expect(await readMissing(client)).toBeTrue()
  expect(client.getQueryData<string>(['missing'])).toBe('here')
  // What the page already shows is not its business
  expect(reads).toBe(1)
})

test('Without a session the page leads to signing in, but it stays while it holds a change that was refused for that', async () => {
  let reloads = 0
  Object.assign(globalThis, { window: { location: { reload: () => reloads++ } } })
  const refuse = () => {
    throw new ApiError(401)
  }
  const read = () => client.fetchQuery({ queryKey: ['other'], queryFn: refuse }).catch(() => {})

  await new MutationObserver(client, { mutationFn: refuse }).mutate().catch(() => {})
  await read()
  expect(reloads).toBe(0)

  client.getMutationCache().clear()
  await read()
  expect(reloads).toBe(1)
  expect(reads).toBe(1)
})
