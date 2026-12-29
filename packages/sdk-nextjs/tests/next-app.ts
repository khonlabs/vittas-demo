import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { launchTracedCommand } from '@vittas/testing/traced-app'
import { $ } from 'bun'

const APP = join(import.meta.dir, 'app')
const NEXT = join(import.meta.dir, '../node_modules/next/dist/bin/next')

const environment = { NEXT_TELEMETRY_DISABLED: '1' }

const STANDALONE = join(APP, '.next/standalone/packages/sdk-nextjs/tests/app')

async function build() {
  await $`node ${NEXT} build`
    .cwd(APP)
    .env({ ...process.env, ...environment, NODE_ENV: 'production' })
    .quiet()
  // Next.js leaves out the source maps, so whoever makes an image copies them, as our README says
  await cp(join(APP, '.next/server'), join(STANDALONE, '.next/server'), { recursive: true })
}

let built: Promise<void> | undefined

type LaunchOptions = {
  runtime?: 'bun' | 'node'
  mode?: 'start' | 'dev' | 'standalone'
  env?: Record<string, string>
}

async function commandOf({ runtime = 'node', mode = 'start' }: LaunchOptions) {
  if (mode === 'dev') return [runtime, NEXT, 'dev']
  await (built ??= build())
  if (mode === 'start') return runtime === 'bun' ? ['bun', '--bun', NEXT, 'start'] : ['node', NEXT, 'start']
  return [runtime, join(STANDALONE, 'server.js')]
}

/** Runs the sample app, which is built once for all tests */
export async function launchNextApp({ env, ...options }: LaunchOptions = {}) {
  const app = await launchTracedCommand({
    command: await commandOf(options),
    cwd: APP,
    ready: /✓ Ready in/,
    env: {
      ...environment,
      NODE_ENV: options.mode === 'dev' ? 'development' : 'production',
      ...env,
    },
  })
  // It says that it is ready before it has run `instrumentation.ts`, and lets the first request wait for that
  await fetch(`${app.url}/static`)
  return app
}
