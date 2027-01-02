import { expect, test } from 'bun:test'
import { wasChanged } from './changed-files'

test('a file is the same whether it is named from the root of the repository, of the app or of the machine', () => {
  const changed = ['apps/api/src/orders.ts']
  expect(wasChanged('src/orders.ts', changed)).toBe(true)
  expect(wasChanged('./src/orders.ts', changed)).toBe(true)
  expect(wasChanged('/srv/apps/api/src/orders.ts', changed)).toBe(true)
})

test('a file whose name only ends the same way is another file', () => {
  expect(wasChanged('src/old-orders.ts', ['src/orders.ts'])).toBe(false)
  expect(wasChanged('src/orders.ts', ['src/orders.tsx', 'orders'])).toBe(false)
  expect(wasChanged('', ['src/orders.ts'])).toBe(false)
})
