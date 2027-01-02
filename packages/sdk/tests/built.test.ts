import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { launchTracedCommand, type TracedApp } from '@vittas/testing/traced-app'

const ORDERS = `${import.meta.dir}/built-orders.ts`

/** Puts the app, its libraries and the SDK into one file, as most builds do */
async function build(name: string, options: { minify: boolean; hasMap: boolean }) {
  const outdir = `${import.meta.dir}/.built/${name}`
  await rm(outdir, { recursive: true, force: true })
  const { outputs } = await Bun.build({
    entrypoints: [`${import.meta.dir}/built-app.ts`],
    outdir,
    naming: '[name].mjs',
    // For `node` Bun reads no map by itself
    target: 'node',
    minify: options.minify,
    sourcemap: options.hasMap ? 'linked' : 'none',
  })
  return outputs.find(({ kind }) => kind === 'entry-point')!.path
}

const launch = (runtime: string, file: string) =>
  launchTracedCommand({ command: [runtime, file], cwd: import.meta.dir, ready: /^listening$/m })

/** The functions and files of a stack that belong to the app, without the numbers of lines */
const ownFrames = (stack = '') =>
  stack
    .split('\n')
    .filter((line) => /^\s+at /.test(line) && !/node_modules|node:|packages\/sdk\/src/.test(line))
    .map((line) => line.trim().replace(/:\d+:\d+(?=\)?$)/, ''))

async function stackOf(app: TracedApp, path: string) {
  await fetch(app.url + path)
  const [exception] = await app.collector.waitFor((spans) => spans.flatMap(({ exceptions }) => exceptions))
  app.collector.spans.length = 0
  return exception!['exception.stacktrace']
}

describe.each(['node', 'bun'])('an app that was built into one file, on %s', (runtime) => {
  describe.each([true, false])('with minify %p', (minify) => {
    let app: TracedApp
    beforeAll(async () => {
      app = await launch(runtime, await build(`${runtime}-${minify}`, { minify, hasMap: true }))
    })
    afterAll(() => app[Symbol.asyncDispose]())

    test('says where an error was in the source, with the names that the functions have there', async () => {
      // Bun never names the class
      const create = runtime === 'node' ? 'OrderService.create' : 'create'
      expect(ownFrames(await stackOf(app, '/create')).slice(0, 2)).toEqual([
        `at #save (${ORDERS})`,
        `at ${create} (${ORDERS})`,
      ])
      expect(ownFrames(await stackOf(app, '/refund'))[0]).toEqual(`at refundOrder (${ORDERS})`)
    })

    test('a library in it is not the code of the app', async () => {
      const [, where] = (await stackOf(app, '/search'))!.split('\n')
      expect(where).toContain('/node_modules/graphql/')
    })

    test('an error in the log, and the one that ends the app, say it too', async () => {
      await fetch(`${app.url}/log`)
      const [log] = await app.collector.waitFor(() =>
        app.collector.logs.filter(({ attributes }) => attributes['exception.stacktrace']),
      )
      expect(log!.attributes['exception.stacktrace']).toContain('/packages/sdk/tests/built-app.ts:')
      const stack = await stackOf(app, '/crash')
      expect(ownFrames(stack)[0]).toMatch(/\bconnect\b.* \(.*\/built-orders\.ts\)$/)
    })
  })

  test('says once what to do when a minified build has no source map', async () => {
    await using app = await launch(runtime, await build(`${runtime}-plain`, { minify: true, hasMap: false }))
    await stackOf(app, '/refund')
    await stackOf(app, '/create')
    expect(app.logs.match(/has no source map/g)).toHaveLength(1)
  })
})
