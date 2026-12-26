import { expect, test } from 'bun:test'
import { LayerSchema } from '@vitthas/contracts'
import { presentSlices, slicesFor, totalOf } from './layers'

test.each([true, false])(
  'every layer is in exactly one part, so no time goes missing (Advanced: %p)',
  (advanced) => {
    const layers = slicesFor(advanced).flatMap((slice) => slice.layers)
    expect(layers.toSorted()).toEqual(LayerSchema.options.toSorted())
  },
)

test('Normal adds the layers of a part together and leaves out parts that took no time', () => {
  const times = { request: 2, guard: 3, handler: 4, provider: 5, db: 0 }
  const parts = presentSlices(times, false).map(({ slice, time }) => [slice.label, time])
  expect(parts).toEqual([
    ['Framework', 5],
    ['Your code', 9],
  ])
  expect(presentSlices(times, true).reduce((sum, { time }) => sum + time, 0)).toBe(totalOf(times))
})
