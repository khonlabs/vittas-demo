import { expect, test } from 'bun:test'
import { lineColors, metricFormat } from './metrics'

const show = (value: number, unit: string, name = 'shop.value') => metricFormat({ name, unit })(value)

test('a value reads the way people write it, whatever unit it was sent in', () => {
  expect(show(0.0052, 's')).toBe('5.2 ms')
  expect(show(1_500_000, 'ns')).toBe('1.5 ms')
  expect(show(158_900_000, 'By')).toBe('159 MB')
  expect(show(512, 'MiBy')).toBe('537 MB')
  expect(show(0, 'By')).toBe('0 B')
  expect(show(12_345, '{order}')).toBe('12,345')
  expect(show(0.25, 'THB')).toBe('0.25 THB')
})

test('a number without a unit is a share only when its name says so', () => {
  expect(show(0.07, '1', 'process.cpu.utilization')).toBe('7.0%')
  expect(show(3, '1', 'shop.open_carts')).toBe('3')
})

test('a line keeps its color when another one gets the highest value', () => {
  const before = lineColors(['orders-api', 'gateway', 'worker'])
  const after = lineColors(['worker', 'orders-api', 'gateway'])
  for (const name of ['orders-api', 'gateway', 'worker']) expect(after(name)).toBe(before(name))
})
