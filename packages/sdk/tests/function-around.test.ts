import { describe, expect, test } from 'bun:test'
import { functionAround, nameBeforeBuild } from '../src/function-around'

/** The name for the line that says `throw` */
const around = (source: string) => {
  const lines = source.split('\n')
  return functionAround(
    lines,
    lines.findIndex((line) => line.includes('throw')),
  )
}

describe('the function around a line', () => {
  test('is a page with its parameters on several lines', () => {
    expect(
      around(`
export default async function Page({
  params,
}: Props) {
  const { id } = await params

  if (id === '0') {
    throw new Error()
  }
}`),
    ).toBe('Page')
  })

  test('is an arrow function, also inside a call', () => {
    expect(
      around(`
export const loadOrder = cache(async (id: string) => {
  throw new Error()
})`),
    ).toBe('loadOrder')
  })

  test('is a method, and not the condition or the call that the line is in', () => {
    expect(
      around(`
class Orders {
  async pay(order: Order) {
    for (const item of order.items) {
      await this.db.transaction(async (tx) => {
        each(item, () => {
          throw new Error()
        })
      })
    }
  }
}`),
    ).toBe('pay')
  })

  test.each([
    ['export default async (request) => {\n  throw 1\n}', 'default'],
    ['class Orders {\n  #load() {\n    throw 1\n  }\n}', '#load'],
    ['class Orders {\n  load = async (id: string) => {\n    throw 1\n  }\n}', 'load'],
    ['class Orders {\n  get<T>(id: T) {\n    throw 1\n  }\n}', 'get'],
    ['const send: (to: string) => void = (to) => {\n  throw 1\n}', 'send'],
    ['export const GET = withUser<Order>(async (request, user) => {\n  throw 1\n})', 'GET'],
    ['export const pay = async (\n  order: Order,\n  user: User,\n) => {\n  throw 1\n}', 'pay'],
    ['const router = {\n  pay: procedure(async ({ input }) => {\n    throw 1\n  }),\n}', 'pay'],
  ])('is found in %j', (source, name) => {
    expect(around(source)).toBe(name)
  })

  test.each([
    'const total = (await load(id)) ?? raise(throw)',
    'const rows = (\n    first ??\n    throw\n  )',
    'const rows = items.map((item) => {\n    throw 1\n  })',
    'const sum = add(1, throw)',
  ])('is not the variable in %j', (body) => {
    expect(around(`function pay() {\n  ${body}\n}`)).toBe('pay')
  })

  test('is not the function above it', () => {
    expect(
      around(`
function other() {
  return 1
}

throw new Error()`),
    ).toBe('<module>')
  })

  test('is on the same line when it is short', () => {
    expect(around(`export const fail = () => { throw new Error() }`)).toBe('fail')
  })
})

test('a name from a build is looked up in a very large file before the app notices', () => {
  const statement = [
    'function create(kind, flags, parent) {',
    '  const node = factory.create(kind, (flags | 4) >>> 0)',
    '  if (isMissing(node)) return parent.find((each) => each.kind === kind)',
    '}',
  ]
  const source = Array.from({ length: 100_000 }, (_, index) => statement[index % statement.length]!)
  const times = Array.from({ length: 8 }, () => {
    const start = performance.now()
    expect(nameBeforeBuild('aB', source, 50_001)).toBe('create')
    return performance.now() - start
  })
  // The others share the machine with something else
  expect(Math.min(...times)).toBeLessThan(15)
})
