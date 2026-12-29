import { vittas } from '@vittas/nextjs'

export const { register, onRequestError } = vittas({
  async register() {
    if (process.env.OWN_OPENTELEMETRY && process.env.NEXT_RUNTIME === 'nodejs')
      (await import('./lib/own-opentelemetry')).startOwn()
  },
  onRequestError(error, { path }) {
    console.log(`own onRequestError ${path} ${error instanceof Error ? error.message : String(error)}`)
  },
})
