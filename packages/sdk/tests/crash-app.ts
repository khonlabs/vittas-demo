import { start, startJob, traceCall } from '@vitthas/sdk'

if (process.env.CRASH) start('hono')

function connect(): never {
  throw new TypeError('DATABASE_URL is missing', { cause: new Error('No value for DATABASE_URL') })
}

const crashes: Record<string, () => unknown> = {
  throws: () => setTimeout(connect, 10),
  rejects: () => setTimeout(async () => connect(), 10),
  'leaves work behind': () =>
    traceCall(startJob({ name: 'import', native: 'job' }), () => void setTimeout(connect, 10)),
  'forgets to wait': () => {
    const importOrders = () => traceCall(startJob({ name: 'import', native: 'job' }), async () => connect())
    void importOrders()
  },
  'rejects without an error': () => setTimeout(() => Promise.reject('no error at all'), 10),
  'exits after its own handler': () => {
    process.on('uncaughtException', (error) => {
      console.error('closing', error)
      process.exit(3)
    })
    setTimeout(connect, 10)
  },
  'gives up': () => process.exit(1),
  'handles its rejections': () => {
    process.on('unhandledRejection', () => console.log('handled'))
    setTimeout(async () => connect(), 10)
  },
}

console.log('starting')
traceCall(startJob({ name: 'migrate', native: 'job' }), () => {})
crashes[process.env.CRASH ?? process.env.WITHOUT_SDK!]!()
setTimeout(() => console.log('still running'), 200)
