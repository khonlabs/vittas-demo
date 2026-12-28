import { expect, test } from 'bun:test'
import { shapeOf } from './path'

test.each([
  ['/reset-password/s3cr3t.reset.token', '/reset-password/:id'],
  ['/users/a%40b.c', '/users/:id'],
  ['/', '/'],
])('%s', (path, shape) => {
  expect(shapeOf(path)).toBe(shape)
})
