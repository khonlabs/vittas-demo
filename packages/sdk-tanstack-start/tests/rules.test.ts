import { expect, test } from 'bun:test'
import { rules } from '../src/rules'

test('a library that Nitro has bundled is not the code of the app', () => {
  const own = '    at place (file:///app/.output/server/_ssr/orders-DK6c9g1h.mjs:65:9)'
  const library = '    at queryWithCache (file:///app/.output/server/_libs/drizzle-orm2.mjs:4054:12)'
  expect([library, own].map(rules.markLibrary!)).toEqual([
    '    at queryWithCache (file:///app/.output/server/node_modules/drizzle-orm2.mjs:4054:12)',
    own,
  ])
})
