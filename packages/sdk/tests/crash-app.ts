import { setTimeout as sleep } from 'node:timers/promises'
import { start, startJob, traceCall, traceService } from '@vittas/sdk'

if (process.env.CRASH) start('hono')

function connect(): never {
  throw new TypeError('DATABASE_URL is missing', { cause: new Error('No value for DATABASE_URL') })
}

const mails = traceService(
  {
    connect: async () => {
      await sleep(5)
      connect()
    },
    /** Not `async`, so the Promise that it returns is the one whose failure it has handled */
    send() {
      const sending = this.connect()
      sending.catch(() => console.log('handled'))
      return sending
    },
    sendAll() {
      return this.connect()
    },
  },
  'mails',
)
function sendLater() {
  const sending = mails.connect()
  sending.catch(() => console.log('handled'))
  return sending
}
const letters = traceService({ send: sendLater.bind(undefined) }, 'letters')

async function welcome() {
  await mails.sendAll()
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
  'returns a failure that it handled': () =>
    traceCall(startJob({ name: 'welcome', native: 'job' }), () => void mails.send()),
  'returns a failure that it handled, from a bound function': () =>
    traceCall(startJob({ name: 'welcome', native: 'job' }), () => void letters.send()),
  'logs who called': () =>
    traceCall(startJob({ name: 'welcome', native: 'job' }), welcome).catch((error: Error) =>
      console.log(error),
    ),
  'is done': () => {},
  'cleans up when it is done': () => {
    process.on('beforeExit', () => {
      // Bun says that there is nothing left to do once more when it then forgets something that the SDK made
      if (process.versions.bun) Bun.gc(true)
      console.log('cleaning up')
    })
  },
  'goes on when it is done': () => {
    process.once('beforeExit', () => setTimeout(() => console.log('one more thing'), 10))
  },
  'handles its rejections': () => {
    // Like a server that is listening
    const open = setInterval(() => {}, 1_000)
    process.on('unhandledRejection', () => {
      console.log('handled')
      setTimeout(() => {
        console.log('still running')
        clearInterval(open)
      }, 100)
    })
    setTimeout(async () => connect(), 10)
  },
}

console.log('starting')
traceCall(startJob({ name: 'migrate', native: 'job' }), () => {})
crashes[process.env.CRASH ?? process.env.WITHOUT_SDK!]!()
