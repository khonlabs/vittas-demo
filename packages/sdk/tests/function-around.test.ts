import { describe, expect, test } from 'bun:test'
import { functionAround } from '../src/function-around'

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

  test('is not the function above it', () => {
    expect(
      around(`
function other() {
  return 1
}

throw new Error()`),
    ).toBeUndefined()
  })

  test('is on the same line when it is short', () => {
    expect(around(`export const fail = () => { throw new Error() }`)).toBe('fail')
  })
})
