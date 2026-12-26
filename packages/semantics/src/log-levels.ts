/** How serious a log is, from least to most. OpenTelemetry splits each into four, which nobody reads apart. */
export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const

export type LogLevel = (typeof LOG_LEVELS)[number]

/** OpenTelemetry numbers severity from 1 to 24. Anything else is not a severity. */
export const logLevelOf = (severity: number): LogLevel | undefined =>
  LOG_LEVELS[Math.floor((severity - 1) / 4)]
