import type { TracingChannelSubscribers } from 'node:diagnostics_channel'
import { listen } from './channels'
import { watchDriverPools } from './driver-pools'
import { safely } from './safely'
import { describeSql } from './sql'
import { startStep, type Step } from './step'

type Command = {
  query?: string
  command?: string
  batchSize?: number
  database?: string | number
  serverAddress?: string
  serverPort?: number
  error?: unknown
}
type Driver = { native: string; system: string; channels: string[] }

/** Libraries that announce the start and end of queries through `diagnostics_channel`, so their code needs no patching */
const DRIVERS: Driver[] = [
  { native: 'postgres.js', system: 'postgresql', channels: ['postgres:query'] },
  { native: 'mysql2', system: 'mysql', channels: ['mysql2:query', 'mysql2:execute'] },
  { native: 'ioredis', system: 'redis', channels: ['ioredis:command', 'ioredis:batch'] },
  { native: 'node-redis', system: 'redis', channels: ['node-redis:command', 'node-redis:batch'] },
]

/** What a Redis client sends when it connects. The command that waits for the connection takes as long, and some fail on older servers without any harm. */
const HANDSHAKE = new Set(['CLIENT', 'HELLO', 'AUTH', 'INFO', 'SELECT'])

const describe = ({ query, command, batchSize }: Command, system: string): { name: string; text?: string } =>
  query === undefined
    ? { name: command?.toUpperCase() ?? `PIPELINE ${batchSize ?? ''}`.trim() }
    : describeSql(query, system)

/** What a subscriber throws ends the whole process, because Node.js reports it as an uncaught exception */
function subscriber({ native, system }: Driver): Partial<TracingChannelSubscribers<Command>> {
  const steps = new WeakMap<Command, Step>()
  const end = (command: Command) => steps.get(command)?.end(command.error)
  return {
    start: (command) =>
      safely(() => {
        const { name, text } = describe(command, system)
        if (system === 'redis' && HANDSHAKE.has(name)) return
        const step = startStep({
          name,
          layer: 'db',
          native,
          attributes: {
            'db.system.name': system,
            'db.namespace': command.database === undefined ? undefined : String(command.database),
            'db.query.text': text,
            'server.address': command.serverAddress,
            'server.port': command.serverPort,
          },
        })
        if (step) steps.set(command, step)
      }),
    // Failed at once, without an async phase
    end: (command) => command.error !== undefined && end(command),
    // The answer has arrived. Time in the callback after this belongs to the app.
    asyncStart: end,
  }
}

export function traceDrivers() {
  for (const driver of DRIVERS) for (const channel of driver.channels) listen(channel, subscriber(driver))
  watchDriverPools()
}
