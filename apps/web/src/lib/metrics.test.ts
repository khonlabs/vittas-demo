import { expect, test } from 'bun:test'
import {
  comparedWithUsual,
  dimensionLabel,
  lineColors,
  matchesMetric,
  metricFormat,
  metricsByService,
  metricTitle,
  runtimeMetricsOf,
} from './metrics'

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
  expect(show(0.0004, '1')).toBe('0.0004')
  expect(show(3, '1', 'shop.open_carts')).toBe('3')
})

test('a line keeps its color when another one gets the highest value', () => {
  const before = lineColors(['orders-api', 'gateway', 'worker'])
  const after = lineColors(['worker', 'orders-api', 'gateway'])
  for (const name of ['orders-api', 'gateway', 'worker']) expect(after(name)).toBe(before(name))
})

test('what every app measures has a title and an order in any language, and everything else goes by its own name', () => {
  const sent = [
    'go.goroutine.count',
    'db.client.connection.count',
    'orders.created',
    'jvm.gc.duration',
    'asyncio.eventloop.delay.p99',
    'cpython.gc.duration',
    'process.memory.usage',
    'php.fpm.queue.length',
    'v8js.gc.duration',
  ]
  expect(runtimeMetricsOf(sent.map((name) => ({ name }))).map(({ name }) => metricTitle(name))).toEqual([
    'Memory',
    'Garbage collection',
    'Garbage collection',
    'Garbage collection',
    'Event loop delay',
    'Goroutines',
    'Waiting for a process',
    'Database connections',
  ])
  expect(metricTitle('orders.created')).toBe('orders.created')
})

const titlesOf = (sent: Parameters<typeof metricsByService>[0]) =>
  metricsByService(sent).map(({ service, environment, metrics }) => [
    `${service} on ${environment}`,
    metrics.map(({ name }) => metricTitle(name)),
  ])

test('a service that counts something itself comes before the others, and starts with what it counts', () => {
  const environment = 'production'
  const titles = titlesOf([
    { name: 'orders.created', service: 'orders-api', environment },
    { name: 'process.cpu.utilization', service: 'gateway', environment },
    { name: 'process.cpu.utilization', service: 'orders-api', environment },
    { name: 'process.memory.usage', service: 'gateway', environment },
    { name: 'process.memory.usage', service: 'orders-api', environment },
  ])
  expect(titles).toEqual([
    ['orders-api on production', ['orders.created', 'Memory', 'Processor use']],
    ['gateway on production', ['Memory', 'Processor use']],
  ])
})

test('what a service measures on staging is not mixed with production', () => {
  const memory = { name: 'process.memory.usage', service: 'orders-api' }
  const titles = titlesOf([
    { ...memory, environment: 'production' },
    { ...memory, environment: 'staging' },
  ])
  expect(titles).toEqual([
    ['orders-api on production', ['Memory']],
    ['orders-api on staging', ['Memory']],
  ])
})

test('a metric is found by its title, its name in the code and its service, in any order', () => {
  const memory = { name: 'process.memory.usage', service: 'orders-api' }
  for (const text of ['', 'Memory', 'memory.usage', 'ORDERS', 'orders memory'])
    expect(matchesMetric(memory, text)).toBe(true)
  expect(matchesMetric(memory, 'memory gateway')).toBe(false)
})

test('an attribute that every app sends is written in plain words, and the others as the app named them', () => {
  expect(dimensionLabel('attributes.v8js.gc.type')).toBe('Kind')
  expect(dimensionLabel('attributes.php.fpm.process.state')).toBe('State')
  expect(dimensionLabel('attributes.payment.method')).toBe('payment.method')
})

test('twice a tiny value does not stand out', () => {
  const stands = (name: string, unit: string, value: number, usual: number) =>
    comparedWithUsual({ name, unit, description: '', attributes: {}, value, usual }).high
  expect(stands('process.cpu.utilization', '1', 0.004, 0.001)).toBe(false)
  expect(stands('process.cpu.utilization', '1', 0.4, 0.1)).toBe(true)
  expect(stands('nodejs.eventloop.delay.p99', 's', 0.004, 0.001)).toBe(false)
  expect(stands('nodejs.eventloop.delay.p99', 's', 0.3, 0.001)).toBe(true)
  expect(stands('process.memory.usage', 'By', 40_000_000, 15_000_000)).toBe(false)
  expect(stands('process.memory.usage', 'By', 900_000_000, 300_000_000)).toBe(true)
  expect(stands('queue.length', '', 0.5, 0.1)).toBe(false)
})

test('a process only stands out when it had clearly more to do than usual', () => {
  const waiting = (value: number, usual: number | null) =>
    comparedWithUsual({
      name: 'db.client.connection.pending_requests',
      description: '',
      unit: '{request}',
      attributes: {},
      value,
      usual,
    })
  expect(waiting(12, 4)).toEqual({ high: true, text: '3.0× the usual 4' })
  expect(waiting(5, 4)).toEqual({ high: false, text: 'Usually 4' })
  expect(waiting(1, 4)).toEqual({ high: false, text: 'Usually 4' })
  // Nothing can be a number of times zero
  expect(waiting(12, 0)).toEqual({ high: true, text: 'Usually 0' })
  expect(waiting(0, 0)).toEqual({ high: false, text: 'Usually 0' })
  expect(waiting(12, null)).toEqual({ high: false, text: '' })
})
