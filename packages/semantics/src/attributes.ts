/** Attributes that every adapter sets on the spans it creates. All other names follow the OpenTelemetry semantic conventions. */
export const FW = {
  /** Framework id, such as `nestjs` */
  name: 'fw.name',
  /** The common layer shared by every framework. See `LAYERS`. */
  layer: 'fw.layer',
  /** What the framework itself calls this step, such as `preHandler hook` */
  native: 'fw.native',
  /** The module or plugin that a step comes from, such as `OrdersModule` */
  module: 'fw.module',
  /** Declared fields that failed validation and the rule they broke, such as `body.amount: isInt`. Never the value. */
  invalid: 'fw.invalid',
  /** On a span that holds an error that no code caught, which ends the task, the thread or the whole process that ran into it. It is no request or job. */
  uncaught: 'fw.uncaught',
  /** On a request with an open-ended answer: milliseconds from its start until that answer began. See `answeredMsOf`. */
  answeredMs: 'fw.answered_ms',
} as const

/** The header the SDK uses to send the project's API key */
export const API_KEY_HEADER = 'x-vittas-key'

/** What an app that does not name its environment runs in */
export const UNNAMED_ENVIRONMENT = 'default'
