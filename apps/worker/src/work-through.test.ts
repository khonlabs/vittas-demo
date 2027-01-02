import { expect, test } from 'bun:test'
import { workThrough } from './work-through'

test('what waited for the last item is still done when that one ends while the list is read', async () => {
  const first = Promise.withResolvers<void>()
  const done: string[] = []
  let reads = 0
  await workThrough({
    async due() {
      const waiting = ['first', 'second'].find((id) => !done.includes(id))
      const list = waiting ? [{ id: waiting }] : []
      // The second read sees the first item as it was before it ended
      if (++reads === 2) {
        first.resolve()
        await Bun.sleep(5)
      }
      return list
    },
    async work({ id }) {
      if (id === 'first') await first.promise
      done.push(id)
    },
    atOnce: 5,
    limits: [{ groupOf: ({ id }) => id, atOnce: 5 }],
    everyMs: 1,
    signal: new AbortController().signal,
    doneUntil: () => {},
  })
  expect(done).toEqual(['first', 'second'])
})

type Limits = Pick<Parameters<typeof workThrough<{ id: string }>>[0], 'atOnce' | 'limits'>

/** Works on everything that is waiting. Each item takes until it is ended, or until all are. */
function workOn(waiting: string[], limits: Limits) {
  const started: string[] = []
  const ends = new Map<string, () => void>()
  const allEnd = Promise.withResolvers<void>()
  const working = workThrough({
    ...limits,
    due: async () => waiting.filter((id) => !started.includes(id)).map((id) => ({ id })),
    work({ id }) {
      started.push(id)
      return Promise.race([allEnd.promise, new Promise<void>((end) => ends.set(id, end))])
    },
    everyMs: 1,
    signal: new AbortController().signal,
    doneUntil: () => {},
  })
  return {
    started,
    end: (id: string) => ends.get(id)!(),
    endAll() {
      allEnd.resolve()
      return working
    },
  }
}

test('a free place goes to the group with the fewest, and the most urgent of its items', async () => {
  const waiting = ['a1', 'a2', 'a3', 'a4', 'a5', 'b1', 'b2', 'c1']
  const { started, end, endAll } = workOn(waiting, {
    atOnce: 4,
    limits: [{ groupOf: ({ id }) => id[0]!, atOnce: 3 }],
  })
  await Bun.sleep(5)
  expect(started).toEqual(['a1', 'b1', 'c1', 'a2'])
  waiting.push('d1')
  end('a1')
  await Bun.sleep(5)
  // `a` has only one and was waiting for longer
  expect(started.slice(4)).toEqual(['d1'])
  await endAll()
  expect(started.toSorted()).toEqual(waiting.toSorted())
})

test('a part of a group that has all the places it may have leaves the others of the group to its other parts', async () => {
  const waiting = ['a1-x', 'a2-x', 'a3-x', 'a4-y', 'a5-z', 'b1-x']
  const { started, end, endAll } = workOn(waiting, {
    atOnce: 10,
    limits: [
      { groupOf: ({ id }) => id[0]!, atOnce: 3 },
      { groupOf: ({ id }) => id.replace(/\d/, ''), atOnce: 2 },
    ],
  })
  await Bun.sleep(5)
  expect(started.toSorted()).toEqual(['a1-x', 'a2-x', 'a4-y', 'b1-x'])
  end('a1-x')
  await Bun.sleep(5)
  expect(started.slice(4)).toEqual(['a3-x'])
  await endAll()
  expect(started.toSorted()).toEqual(waiting)
})

/** Does all of these at once, and returns what was heard about how far it is */
function doneUntilOf(items: Record<string, () => Promise<unknown>>) {
  const heard: number[] = []
  const all = workThrough({
    due: async () => Object.keys(items).map((id) => ({ id })),
    async work({ id }) {
      await items[id]!()
      delete items[id]
    },
    atOnce: 5,
    limits: [{ groupOf: ({ id }) => id, atOnce: 5 }],
    everyMs: 1,
    signal: new AbortController().signal,
    doneUntil: (at) => heard.push(at),
  })
  return { heard, all }
}

test('everything counts as done up to the start of the one that still runs', async () => {
  const slow = Promise.withResolvers<void>()
  const start = Date.now()
  const { heard, all } = doneUntilOf({ slow: () => slow.promise, quick: () => Bun.sleep(50) })
  await Bun.sleep(100)
  expect(heard).toHaveLength(1)
  expect(heard[0]! - start).toBeLessThan(50)
  slow.resolve()
  await all
  expect(heard.at(-1)! - start).toBeGreaterThanOrEqual(100)
})

test('nothing counts as done when it fails', async () => {
  const { heard, all } = doneUntilOf({ broken: () => Promise.reject(new Error('No answer')) })
  await expect(all).rejects.toThrow('No answer')
  expect(heard).toBeEmpty()
})
