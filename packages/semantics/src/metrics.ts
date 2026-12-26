/** Metrics that the SDK measures by itself. The names and units follow the OpenTelemetry semantic conventions. */
export const RUNTIME_METRICS = {
  memory: { name: 'process.memory.usage', unit: 'By', description: 'Memory that the process holds' },
  garbageCollection: { name: 'v8js.gc.duration', unit: 's', description: 'How long it takes to free memory' },
  cpu: {
    name: 'process.cpu.utilization',
    unit: '1',
    description: 'Share of all processors of the machine',
  },
  eventLoopDelay: {
    name: 'nodejs.eventloop.delay.p99',
    unit: 's',
    description: 'How late the slowest 1% of checks were',
  },
  connections: {
    name: 'db.client.connection.count',
    unit: '{connection}',
    description: 'Busy with a query or a transaction',
  },
  connectionQueue: {
    name: 'db.client.connection.pending_requests',
    unit: '{request}',
    description: 'Queries that wait until one is free',
  },
} as const

export type RuntimeMetric = (typeof RUNTIME_METRICS)[keyof typeof RUNTIME_METRICS]

/** What these metrics are measured apart for */
export const RUNTIME_ATTRIBUTES = {
  /** Whether a collection was `minor`, which is short, or `major`, which goes through all memory */
  collection: 'v8js.gc.type',
  pool: 'db.client.connection.pool.name',
  connectionState: 'db.client.connection.state',
} as const
