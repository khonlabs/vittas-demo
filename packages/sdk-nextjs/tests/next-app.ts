import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { launchTracedCommand } from '@vittas/testing/traced-app'
import { $ } from 'bun'

const folderOf = (app: AppName) => join(import.meta.dir, app)
const NEXT = join(import.meta.dir, '../node_modules/next/dist/bin/next')

const environment = { NEXT_TELEMETRY_DISABLED: '1' }

const STANDALONE = join(folderOf('app'), '.next/standalone/packages/sdk-nextjs/tests/app')

/** `cached-app` makes parts of its pages in advance, which has to be on for a whole app */
type AppName = 'app' | 'cached-app'

async function build(app: AppName) {
  await $`node ${NEXT} build`
    .cwd(folderOf(app))
    .env({ ...process.env, ...environment, NODE_ENV: 'production' })
    .quiet()
  // Next.js leaves out the source maps, so whoever makes an image copies them, as our README says
  if (app === 'app')
    await cp(join(folderOf(app), '.next/server'), join(STANDALONE, '.next/server'), { recursive: true })
}

const built: Partial<Record<AppName, Promise<void>>> = {}

type LaunchOptions = {
  name?: AppName
  runtime?: 'bun' | 'node'
  mode?: 'start' | 'dev' | 'standalone'
  env?: Record<string, string>
}

async function commandOf({ name = 'app', runtime = 'node', mode = 'start' }: LaunchOptions) {
  if (mode === 'dev') return [runtime, NEXT, 'dev']
  await (built[name] ??= build(name))
  if (mode === 'start') return runtime === 'bun' ? ['bun', '--bun', NEXT, 'start'] : ['node', NEXT, 'start']
  return [runtime, join(STANDALONE, 'server.js')]
}

/** Runs a sample app, which is built once for all tests of a file */
export async function launchNextApp({ env, ...options }: LaunchOptions = {}) {
  const app = await launchTracedCommand({
    command: await commandOf(options),
    cwd: folderOf(options.name ?? 'app'),
    ready: /✓ Ready in/,
    env: {
      ...environment,
      NODE_ENV: options.mode === 'dev' ? 'development' : 'production',
      ...env,
    },
  })
  // It says that it is ready before it has run `instrumentation.ts`, and lets the first request wait for that
  await fetch(`${app.url}/${options.name === 'cached-app' ? 'known' : 'static'}`)
  return app
}
