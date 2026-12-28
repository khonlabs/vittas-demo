import { expect, test } from 'bun:test'
import { placeLabels } from './deploy-labels'

const WIDTH = 1000
const labelsOf = (...deploys: [at: number, label: string][]) =>
  placeLabels(
    deploys.map(([at, label]) => ({ at, label })),
    WIDTH,
  ).map(({ at, size, flip, items }) => ({
    from: flip ? at - size : at,
    to: flip ? at : at + size,
    names: items.map(({ label }) => label),
  }))

test('deploys that are too close for two labels share the label of the first', () => {
  expect(labelsOf([100, 'v1'], [120, 'v2'], [400, 'v3']).map(({ names }) => names)).toEqual([
    ['v1', 'v2'],
    ['v3'],
  ])
})

test('a label near the right edge goes to the left of its deploy', () => {
  expect(labelsOf([990, 'v2 on production'])).toEqual([{ from: 818, to: 990, names: ['v2 on production'] }])
})

test('a label is cut before it would cover the one next to it or leave the chart', () => {
  const [bad, back] = labelsOf([700, 'v2 on production'], [900, 'v1 on production'])
  expect(bad).toEqual({ from: 700, to: 872, names: ['v2 on production'] })
  expect(back).toEqual({ from: 900, to: WIDTH, names: ['v1 on production'] })
  expect(labelsOf([700, 'v2 on production'], [970, 'v1 on production'])[1]).toMatchObject({
    from: 872,
    to: 970,
  })
})
