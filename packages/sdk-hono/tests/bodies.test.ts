import { afterAll, beforeAll, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

const KINDS = [
  'text',
  'nothing',
  'blob',
  'form',
  'file',
  'part of a file',
  'stream of a file',
  'stream',
  'stream with a length',
  'direct stream',
  'generator',
  'changed stream',
  'half of a stream',
  'half of a file',
  'own class',
  'text again',
  'long text again',
  'stream again',
  'text of another service',
  'stream of another service',
  'zipped stream of another service',
  'zipped stream again',
  'classes',
]

let traced: TracedApp
let plain: TracedApp

beforeAll(async () => {
  const file = `${import.meta.dir}/bodies-app.ts`
  ;[traced, plain] = await Promise.all([
    launchTracedApp(file),
    launchTracedApp(file, { env: { OTEL_SDK_DISABLED: 'true' } }),
  ])
})
afterAll(() => Promise.all([traced[Symbol.asyncDispose](), plain[Symbol.asyncDispose]()]))

/** Everything that goes over the connection, except for the time and how the name of a header is written */
const answerOf = ({ url }: TracedApp, method: string, path: string) =>
  new Promise<string>((resolve, reject) => {
    const parts: Buffer[] = []
    const { hostname, port } = new URL(url)
    const head = `${method} ${encodeURI(path)} HTTP/1.1\r\nhost: app\r\naccept-encoding: gzip\r\nconnection: close\r\n\r\n`
    const socket = connect(Number(port), hostname, () => socket.write(head))
    socket
      .on('data', (part) => parts.push(Buffer.from(part)))
      .on('error', reject)
      .on('close', () => {
        const [start = '', ...rest] = Buffer.concat(parts).toString('latin1').split('\r\n\r\n')
        const headers = start.replace(/^[\w-]+(?=:)/gm, (name) => name.toLowerCase())
        resolve([headers.replace(/^date: .*$/m, ''), ...rest].join('\r\n\r\n'))
      })
  })

test.concurrent.each(
  ['/', '/zip/'].flatMap((folder) =>
    KINDS.flatMap((kind) => ['GET', 'HEAD'].map((method) => [method, folder + kind])),
  ),
)('%s %s goes out as without the SDK', async (method, path) => {
  const [withSdk, without] = await Promise.all([
    answerOf(traced, method!, path!),
    answerOf(plain, method!, path!),
  ])
  // Two sample apps have the same file, and the same services behind them
  expect(withSdk).toBe(without)
  expect(without).toStartWith('HTTP/1.1 2')
})
