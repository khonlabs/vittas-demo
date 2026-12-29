import { expect, test } from 'bun:test'
import * as measured from '../src'
import * as unmeasured from '../src/unmeasured'

test('the Edge runtime and the browser get every function that a server has', () => {
  expect(Object.keys(unmeasured).toSorted()).toEqual(Object.keys(measured).toSorted())
})

test('there, the functions of the app work without being measured', async () => {
  const calls: unknown[] = []
  const { register, onRequestError } = unmeasured.vittas({
    register: () => calls.push('register'),
    onRequestError: (error) => calls.push(error),
  })
  await register()
  await onRequestError('failed', { path: '/', method: 'GET', headers: {} }, {})
  expect(calls).toEqual(['register', 'failed'])
  const orders = { find: () => 7 }
  expect(unmeasured.traceService(orders, 'orders')).toBe(orders)
  expect(unmeasured.traceJob('job', orders.find)()).toBe(7)
  unmeasured.counter('orders').add(1)
})
