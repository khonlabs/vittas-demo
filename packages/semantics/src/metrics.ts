/** Metrics that the SDK measures in every process. The names follow the OpenTelemetry semantic conventions. */
export const RUNTIME_METRICS = {
  memory: 'process.memory.usage',
  cpu: 'process.cpu.utilization',
  eventLoopDelay: 'nodejs.eventloop.delay.p99',
} as const
