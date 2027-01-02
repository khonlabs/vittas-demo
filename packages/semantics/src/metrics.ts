/** Metrics that the SDK measures by itself. The names and units follow the OpenTelemetry semantic conventions. */
export const RUNTIME_METRICS = {
  memory: { name: 'process.memory.usage', unit: 'By', description: 'Memory that the process holds' },
  garbageCollection: { name: 'v8js.gc.duration', unit: 's', description: 'How long it takes to free memory' },
  cpu: {
    name: 'process.cpu.utilization',
    unit: '1',
    description: 'Share of the processors that the app can use',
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

/** What the SDKs for Go, Java, Python, PHP and .NET measure in place of the event loop and `v8js`. Units and descriptions are in their code. */
export const GO_METRICS = {
  garbageCollection: 'go.gc.pause.duration',
  schedulingDelay: 'go.schedule.duration.p99',
  goroutines: 'go.goroutine.count',
} as const
export const JVM_METRICS = {
  heap: 'jvm.memory.used',
  garbageCollection: 'jvm.gc.duration',
  threads: 'jvm.thread.count',
} as const
export const PYTHON_METRICS = {
  garbageCollection: 'cpython.gc.duration',
  eventLoopDelay: 'asyncio.eventloop.delay.p99',
  threads: 'process.thread.count',
} as const

export const PHP_METRICS = {
  garbageCollection: 'php.gc.duration',
  processes: 'php.fpm.process.count',
  requestQueue: 'php.fpm.queue.length',
} as const

export const DOTNET_METRICS = {
  heap: 'dotnet.gc.last_collection.heap.size',
  garbageCollection: 'dotnet.gc.pause.time',
  threads: 'dotnet.thread_pool.thread.count',
  threadQueue: 'dotnet.thread_pool.queue.length',
} as const

export type RuntimeMetric = (typeof RUNTIME_METRICS)[keyof typeof RUNTIME_METRICS]

/** What these metrics are measured apart for */
export const RUNTIME_ATTRIBUTES = {
  /** Whether a collection was `minor`, which is short, or `major`, which goes through all memory */
  collection: 'v8js.gc.type',
  /** The same for Java, in the words of its collector, such as `end of minor GC` */
  jvmCollection: 'jvm.gc.action',
  /** Python looks through all objects in generation `2`, and through new ones in the others */
  pythonCollection: 'cpython.gc.generation',
  /** Whether a process of PHP-FPM is `active` or `idle` */
  processState: 'php.fpm.process.state',
  pool: 'db.client.connection.pool.name',
  connectionState: 'db.client.connection.state',
} as const
