import { expect, test } from 'bun:test'
import { createQueue } from './queue'

test('work waits for what came before it, and goes on after something failed', async () => {
  const inTurn = createQueue()
  const happened: string[] = []
  const work = (name: string, ms: number) => async () => {
    happened.push(`${name} starts`)
    await Bun.sleep(ms)
    happened.push(`${name} ends`)
    if (name === 'slow') throw new Error('It failed')
    return name
  }
  const turns = [inTurn(work('slow', 20)), inTurn(work('fast', 0))]
  expect(await Promise.allSettled(turns)).toMatchObject([
    { status: 'rejected' },
    { status: 'fulfilled', value: 'fast' },
  ])
  expect(happened).toEqual(['slow starts', 'slow ends', 'fast starts', 'fast ends'])
})
