import { expect, test } from 'bun:test'
import { Batches } from '../src/batches'
import type { Outbox } from '../src/outbox'

/** An outbox that only remembers how many items each batch had */
function collect() {
  const posted: number[] = []
  const state = { isEmpty: true, preparing: undefined as Promise<void> | undefined }
  const outbox = Object.assign(state, {
    post: (_count: number, serialize: () => Uint8Array | undefined) => void posted.push(serialize()![0]!),
  })
  const batches = new Batches<string>(outbox as unknown as Outbox, {
    serialize: (items) => Uint16Array.of(items.length) as never,
    prepare: () => state.preparing,
    prepareNow: () => {},
  })
  return { posted, outbox, batches }
}

test('many small items make one large batch, and long ones a batch that Vittas still accepts', () => {
  const { posted, batches } = collect()
  for (let i = 0; i < 2_048; i++) batches.add('step', 500)
  for (let i = 0; i < 200; i++) batches.add('line', 20_000)
  expect(posted).toEqual([2_048, 100, 100])
})

test('a quiet app sends within about a second, but makes no small batches while others wait', async () => {
  const { posted, outbox, batches } = collect()
  outbox.isEmpty = false
  batches.add('first', 1)
  await Bun.sleep(1_200)
  expect(posted).toEqual([])
  batches.add('second', 1)
  outbox.isEmpty = true
  await Bun.sleep(1_200)
  expect(posted).toEqual([2])
})

test('what comes in while a batch is made ready waits for the next one', async () => {
  const { posted, outbox, batches } = collect()
  const { promise, resolve } = Promise.withResolvers<void>()
  outbox.preparing = promise
  batches.add('first', 1)
  batches.post()
  batches.add('second', 1)
  batches.add('third', 1)
  batches.post()
  expect(posted).toEqual([])
  outbox.preparing = undefined
  resolve()
  await batches.postAll()
  expect(posted).toEqual([1, 2])
})
