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
    groupOf: ({ id }) => id,
    atOncePerGroup: 5,
    everyMs: 1,
    signal: new AbortController().signal,
  })
  expect(done).toEqual(['first', 'second'])
})
