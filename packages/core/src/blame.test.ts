import { describe, expect, test } from 'bun:test'
import type { Deploy, StackFrame } from '@vittas/contracts'
import { changedCodeOf, isLikelyCause, isSoonAfterDeploy } from './blame'

const deployed = (...filesChanged: string[]): Deploy => ({
  id: crypto.randomUUID(),
  service: 'shop',
  environment: 'production',
  version: '1.1.0',
  previousVersion: '1.0.0',
  ts: 0,
  source: 'reported',
  commit: null,
  message: null,
  author: null,
  filesChanged,
})
const frame = (file: string, inApp = true): StackFrame => ({ fn: 'run', file, line: 1, inApp })
const many = (count: number, ...files: string[]) => Array.from({ length: count }, () => deployed(...files))

const CART = [frame('node_modules/pg/client.js', false), frame('src/cart.ts'), frame('src/server.ts')]

test('an error in one of the first requests after many good ones comes from the deploy', () => {
  const first = { before: 1000, after: 1 }
  expect(isLikelyCause(deployed(), { quiet: first, stack: CART, earlier: [] })).toBe(true)
  expect(isLikelyCause(deployed('src/other.ts'), { quiet: first, stack: CART, earlier: [] })).toBe(true)
})

test('an error after many good requests on the new version can have come from anything', () => {
  const quiet = { before: 1000, after: 300 }
  expect(isLikelyCause(deployed(), { quiet, stack: CART, earlier: [] })).toBe(false)
})

test('a handful of requests before the deploy does not show that an error is new', () => {
  expect(isSoonAfterDeploy({ before: 10, after: 1 })).toBe(false)
  expect(isSoonAfterDeploy({ before: 0, after: 1 })).toBe(false)
  expect(isSoonAfterDeploy({ before: 20, after: 1 })).toBe(true)
})

describe('when CI says which files a deploy changed', () => {
  const late = { before: 1000, after: 900 }

  test('code that is rarely changed and fails after it was is a reason of its own', () => {
    const earlier = many(50, 'src/server.ts', 'src/mail.ts')
    const cart = [frame('src/cart.ts')]
    expect(isLikelyCause(deployed('apps/api/src/cart.ts'), { quiet: late, stack: cart, earlier })).toBe(true)
    expect(isLikelyCause(deployed('src/mail.ts'), { quiet: late, stack: cart, earlier })).toBe(false)
  })

  test('a file that every deploy changes is no reason', () => {
    const earlier = many(50, 'src/server.ts', 'src/mail.ts')
    expect(isLikelyCause(deployed('src/server.ts'), { quiet: late, stack: CART, earlier })).toBe(false)
  })

  test('without other deploys to compare with, nobody knows how often the file changes', () => {
    expect(isLikelyCause(deployed('src/cart.ts'), { quiet: late, stack: CART, earlier: [] })).toBe(false)
    // Deploys from before CI said so prove nothing either
    expect(isLikelyCause(deployed('src/cart.ts'), { quiet: late, stack: CART, earlier: many(50) })).toBe(
      false,
    )
  })

  test('a few deploys that left the code alone make up for an error that came a little later', () => {
    const quiet = { before: 1000, after: 100 }
    const earlier = many(4, 'src/mail.ts')
    expect(isLikelyCause(deployed('src/cart.ts'), { quiet, stack: CART, earlier })).toBe(true)
    expect(isLikelyCause(deployed('src/mail.ts'), { quiet, stack: CART, earlier })).toBe(false)
  })

  test('libraries in the stack are not the code of the app', () => {
    expect(changedCodeOf(CART, deployed('node_modules/pg/client.js'))).toBe(false)
  })
})

describe('of errors that have nothing to do with a deploy, at most 1 in 20 gets one as its cause', () => {
  const REQUESTS = 20_000
  /** Blames errors that start at every single request, with these requests between one deploy and the next */
  function shareBlamed(gaps: number[], filesOf: (i: number) => string[] = () => []) {
    const deploys = gaps.map((_, i) => deployed(...filesOf(i)))
    let [blamed, total] = [0, 0]
    for (let i = 20; i < gaps.length; i++)
      for (let after = 1; after <= gaps[i]!; after++) {
        const earlier = deploys.slice(0, i).toReversed()
        // Each error is in another of 10 files
        const stack = [frame(`src/${(i * 7 + after) % 10}.ts`)]
        if (isLikelyCause(deploys[i]!, { quiet: { before: gaps[i - 1]!, after }, stack, earlier })) blamed++
        total++
      }
    return blamed / total
  }
  const often = (...gaps: number[]) =>
    Array.from({ length: Math.ceil(REQUESTS / gaps.reduce((a, b) => a + b)) + 20 }, () => gaps).flat()

  test.each([
    ['regular deploys', often(400)],
    ['three deploys a day and none at night', often(40, 30, 330)],
    ['deploys every weekday', often(100, 100, 100, 100, 300)],
    ['two deploys right after each other', often(1, 399)],
  ])('with %s', (_, gaps) => {
    expect(shareBlamed(gaps)).toBeLessThanOrEqual(0.05)
    // Each deploy changes one file that all of them change, and one that few others do
    expect(shareBlamed(gaps, (i) => ['src/0.ts', `src/${i % 10}.ts`])).toBeLessThanOrEqual(0.05)
  })
})
