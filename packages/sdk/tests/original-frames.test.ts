import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { learnOrigins, originalStack } from '../src/original-frames'
import { type Runtime, setRuntime } from '../src/runtime'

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
  setRuntime({ rules: { buildFolder: () => build } } as Runtime)
  await mkdir(join(build, 'server'), { recursive: true })
})
afterAll(async () => {
  setRuntime(undefined)
  await rm(app, { recursive: true })
})

const write = (name: string, map: unknown) =>
  Bun.write(join(build, `server/${name}.js.map`), typeof map === 'string' ? map : JSON.stringify(map))

const frameIn = (name: string, position = '1:1') => `    at a (${build}/server/${name}.js:${position})`
async function originalOf(...frames: string[]) {
  const stack = frames.join('\n')
  await learnOrigins([stack])
  return originalStack(stack).split('\n').filter(Boolean)
}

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
    expect(await originalOf(frameIn(name))).toEqual([`    at Page (${path}:2:3)`])
  })

  test.each([
    'webpack://_N_E/?6ce1',
    'webpack://_N_E/webpack/bootstrap',
    'webpack://_N_E/external commonjs "pg"',
    'turbopack:///[turbopack]/nodejs/runtime/build-base.ts',
  ])('is left out when the bundler wrote it, as in %s', async (source) => {
    const name = String(Bun.hash(source))
    await write(name, mapOf(source))
    expect(await originalOf(frameIn(name))).toEqual([])
  })

  test('is found in a map with several parts', async () => {
    const sections = [
      { offset: { line: 0, column: 0 }, map: mapOf('../../app/first.ts') },
      { offset: { line: 0, column: 50 }, map: mapOf('../../app/second.ts') },
    ]
    await write('parts', { version: 3, sections })
    expect(await originalOf(frameIn('parts', '1:20'), frameIn('parts', '1:60'))).toEqual([
      '    at Page (app/first.ts:2:3)',
      '    at Page (app/second.ts:2:3)',
    ])
  })

  test('follows a file that is built again under the same name', async () => {
    await write('again', mapOf('../../app/before.ts'))
    expect((await originalOf(frameIn('again')))[0]).toContain('app/before.ts')
    await write('again', mapOf('../../app/after.ts'))
    const later = new Date(Date.now() + 5_000)
    await utimes(join(build, 'server/again.js.map'), later, later)
    expect((await originalOf(frameIn('again')))[0]).toContain('app/after.ts')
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
    expect(await originalOf(frame, frameIn('fine'))).toEqual([frame, '    at Page (app/fine.ts:2:3)'])
  })
})

test.each([
  ['a name that is too long', `/${'a'.repeat(300)}.js`],
  ['a character that no file has', '/app/a\0b.js'],
  ['a wrong address', 'file:///app/%E0%A4%A.js'],
  ['a file on another machine', 'file://files.example.com/app.js'],
])('text that looks like a frame, with %s, costs the other frames nothing', async (_, file) => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  // As in an app without a framework that knows the folder of the build
  setRuntime({ rules: {} } as Runtime)
  try {
    await write('beside', mapOf('../../app/beside.ts'))
    const frame = `    at a (${file}:1:1)`
    expect(await originalOf(frame, frameIn('beside'))).toEqual([
      frame,
      `    at Page (${app}/app/beside.ts:2:3)`,
    ])
    expect(warn).not.toHaveBeenCalled()
  } finally {
    setRuntime({ rules: { buildFolder: () => build } } as Runtime)
    warn.mockRestore()
  }
})

test('files next to the build are not read', async () => {
  await Bun.write(join(app, '.next-old/x.js.map'), JSON.stringify(mapOf('../app/old.ts')))
  const frames = [`    at a (${app}/.next-old/x.js:1:1)`, `    at a (${build}/../.next-old/x.js:1:1)`]
  expect(await originalOf(...frames)).toEqual(frames)
})

test('a line that never ends costs no time', async () => {
  const frame = `    at  ${'(/ '.repeat(60_000)}`
  const start = performance.now()
  const [line] = await originalOf(frame)
  expect(frame).toStartWith(line!)
  expect(performance.now() - start).toBeLessThan(50)
})

test('reads a map however it is written, with a folder for its sources and without some of their content', async () => {
  const map = {
    ignored: [{ deep: ['"}'] }, -12.5, null, true, { a: 1 }, []],
    sourcesContent: [
      null,
      'say("\\"mappings\\":\\"")\nexport function pay() {\n  throw new Error("รายการ")\n}\n',
    ],
    sourceRoot: '../../server/',
    sources: ['empty.ts', 'pay.ts'],
    mappings: 'ACEE,UDFF',
    version: 3,
  }
  await write('spaced', JSON.stringify(map, null, 2))
  expect(await originalOf(frameIn('spaced'), frameIn('spaced', '1:11'))).toEqual([
    '    at pay (server/pay.ts:3:3)',
    '    at a (server/empty.ts:1:1)',
  ])
})
