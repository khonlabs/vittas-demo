import { describe, expect, test } from 'bun:test'
import type { Router } from './express'
import { patternOf } from './paths'

type MakeRouter = () => Router & { use: (path: unknown, run: () => void) => void }

/** Only Express 5 comes with types */
const load = async (library: string) => ((await import(library)) as { default: unknown }).default
const express5 = (await load('express')) as { Router: MakeRouter }
const express4 = (await load('express-4')) as { Router: MakeRouter }
const router22 = (await load('router-2.2')) as MakeRouter

/** Each of them keeps something else about a path: the text, only a function, or a regular expression */
const ROUTERS: [name: string, make: MakeRouter][] = [
  ['Express 5 with router 2.3', express5.Router],
  ['Express 5 with router 2.2', router22],
  ['Express 4', express4.Router],
]

describe.each(ROUTERS)('the path that a router was added on, in %s', (name, make) => {
  const patternIn = (path: unknown, address: string) => {
    const router = make()
    router.use(path, () => {})
    const [layer] = router.stack
    return patternOf(layer!, address)
  }

  test.each([
    ['/api', '/api'],
    ['/tenants/:tenant', '/tenants/acme'],
    ['/tenants/:tenant', '/tenants/tenants'],
    ['/:tenant/members', '/members/members'],
    ['/shops/:shop/items/:item', '/shops/1/items/1'],
    ['/users/:name', '/users/ann%40x.com'],
    ['/@:user', '/@ann%40x.com'],
    ['/v2/org-:org', '/v2/org-2'],
    ['/user-:id', '/user-s'],
    ['/trips/:from-:to', '/trips/1-o'],
    ['/trips/:from-:to', '/trips/1-1'],
  ])('%s for %s', (path, address) => {
    expect(patternIn(path, address)).toBe(path)
  })

  test('has no value in it when it is a regular expression, or every value would be a route of its own', () => {
    expect(patternIn(/^\/(?:en|th)\/\w+/, '/en/somchai')).toBe(
      name === 'Express 5 with router 2.2' ? '/*' : String.raw`/^\/(?:en|th)\/\w+/`,
    )
  })

  test('is the one of several that matched', () => {
    expect(patternIn(['/shops/:shop', '/stores/:store'], '/stores/7')).toBe('/stores/:store')
  })

  test('names a wildcard', () => {
    const [path, pattern] = name === 'Express 4' ? ['/files/*', '/files/*'] : ['/files/*path', '/files/*path']
    expect(patternIn(path, '/files/a%20b/c')).toBe(pattern!)
  })
})

test('parameters of Express 4 with a rule of their own keep their places', () => {
  const router = express4.Router()
  router.use(String.raw`/d/:day(\d+)/i/:item(\d+)`, () => {})
  expect(patternOf(router.stack[0]!, '/d/1/i/1')).toBe('/d/:day/i/:item')
})
