import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { originalFrames } from '../src/original-frames'

const PAGE = 'export default function Page() {\n  throw new Error()\n}\n'

/** Everything on the first line of the built file comes from line 2, column 3 of the source */
const mapOf = (source: string, content = PAGE) => ({
  version: 3,
  sources: [source],
  sourcesContent: [content],
  names: [],
  mappings: 'AACE',
})

let app: string
let build: string
beforeAll(async () => {
  app = await mkdtemp(join(tmpdir(), 'vittas-frames-'))
  build = join(app, '.next')
  await mkdir(join(build, 'server'), { recursive: true })
})
afterAll(() => rm(app, { recursive: true }))

const write = (name: string, map: unknown) =>
  Bun.write(join(build, `server/${name}.js.map`), typeof map === 'string' ? map : JSON.stringify(map))

const frameIn = (name: string, position = '1:1') => `    at a (${build}/server/${name}.js:${position})`
const originalOf = (...frames: string[]) => originalFrames(frames, build)

describe('a frame in a file that was built', () => {
  test.each([
    ['webpack://_N_E/./app/orders/[id]/page.tsx', 'app/orders/[id]/page.tsx'],
    ['webpack://_N_E/./app/page.tsx?5d4b', 'app/page.tsx'],
    ['webpack://_N_E/./app/100%/page.tsx', 'app/100%/page.tsx'],
    ['webpack://_N_E/../../packages/orders/find.ts', 'packages/orders/find.ts'],
    [
      'webpack://next/../../../src/server/web/revalidate.ts',
      'node_modules/next/src/server/web/revalidate.ts',
    ],
    ['turbopack:///[project]/app/%5Bid%5D/page.tsx', 'app/[id]/page.tsx'],
    ['../../app/%5Bid%5D/page.tsx', 'app/[id]/page.tsx'],
  ])('of %s says where it is in the app', async (source, path) => {
    const name = String(Bun.hash(source))
    await write(name, mapOf(source))
    expect(originalOf(frameIn(name))).toEqual([`    at Page (${path}:2:3)`])
  })

  test.each([
    'webpack://_N_E/?6ce1',
    'webpack://_N_E/webpack/bootstrap',
    'webpack://_N_E/external commonjs "pg"',
    'turbopack:///[turbopack]/nodejs/runtime/build-base.ts',
  ])('is left out when the bundler wrote it, as in %s', async (source) => {
    const name = String(Bun.hash(source))
    await write(name, mapOf(source))
    expect(originalOf(frameIn(name))).toEqual([])
  })

  test('is found in a map with several parts', async () => {
    const sections = [
      { offset: { line: 0, column: 0 }, map: mapOf('../../app/first.ts') },
      { offset: { line: 0, column: 50 }, map: mapOf('../../app/second.ts') },
    ]
    await write('parts', { version: 3, sections })
    expect(originalOf(frameIn('parts', '1:20'), frameIn('parts', '1:60'))).toEqual([
      '    at Page (app/first.ts:2:3)',
      '    at Page (app/second.ts:2:3)',
    ])
  })

  test('follows a file that is built again under the same name', async () => {
    await write('again', mapOf('../../app/before.ts'))
    expect(originalOf(frameIn('again'))[0]).toContain('app/before.ts')
    await write('again', mapOf('../../app/after.ts'))
    const later = new Date(Date.now() + 5_000)
    await utimes(join(build, 'server/again.js.map'), later, later)
    expect(originalOf(frameIn('again'))[0]).toContain('app/after.ts')
  })

  test.each([
    ['no map', undefined],
    ['a page of HTML in place of it', '<html>'],
    ['a map without anything', {}],
    ['a source with a wrong address', mapOf('https://example.com/%E0%A4%A')],
  ])('stays as it is with %s', async (name, map) => {
    if (map) await write('odd', map)
    const frame = frameIn(map ? 'odd' : name.replace(' ', '-'))
    await write('fine', mapOf('../../app/fine.ts'))
    expect(originalOf(frame, frameIn('fine'))).toEqual([frame, '    at Page (app/fine.ts:2:3)'])
  })
})

test('files next to the build are not read', async () => {
  await Bun.write(join(app, '.next-old/x.js.map'), JSON.stringify(mapOf('../app/old.ts')))
  const frames = [`    at a (${app}/.next-old/x.js:1:1)`, `    at a (${build}/../.next-old/x.js:1:1)`]
  expect(originalOf(...frames)).toEqual(frames)
})

test('a line that never ends costs no time', () => {
  const frame = `    at  ${'(/ '.repeat(60_000)}`
  const start = performance.now()
  expect(originalOf(frame)).toEqual([frame])
  expect(performance.now() - start).toBeLessThan(50)
})
