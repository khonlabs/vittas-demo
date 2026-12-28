import 'reflect-metadata'
import { type DynamicModule, Inject, Module, type OnApplicationShutdown, Optional } from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'
import {
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  safely,
  startAlone,
  traceJob,
  traceService,
  type VittasOptions,
  warn,
} from '@vittas/sdk'
import { traceClasses } from './classes'
import { traceClients } from './clients'
import { traceEnhancers } from './enhancers'
import { traceHttpExceptions } from './exceptions'
import { traceHandlers } from './handlers'
import { traceInstances } from './instances'
import { captureLogger } from './logger'
import { traceMessages } from './messages'
import { traceHttpAdapter } from './middleware'
import { traceStartup } from './startup'

export { counter, flush, gauge, histogram, traceJob, traceService, type VittasOptions }

const PARTS = [
  traceClasses,
  traceHandlers,
  traceEnhancers,
  traceHttpExceptions,
  traceInstances,
  traceMessages,
  traceClients,
  captureLogger,
  traceStartup,
]

const OTHER_COPY =
  'Only the requests of this app are measured, not the steps in them, because it uses another copy of @nestjs/core than @vittas/nestjs does. Install the same version of NestJS for both.'

/**
 * Sends every step of a NestJS app to Vittas, with its logs and metrics. Add it once to the `imports` of the root module.
 *
 * ```ts
 * @Module({ imports: [VittasModule.forRoot()] })
 * export class AppModule {}
 * ```
 */
@Module({})
export class VittasModule implements OnApplicationShutdown {
  static forRoot(options?: VittasOptions): DynamicModule {
    startAlone('nestjs', options)
    // Each one stands alone, so a part of NestJS that is not as expected only costs what it would have measured
    if (getRuntime()) for (const trace of PARTS) safely(trace)
    return { module: VittasModule }
  }

  /** The host is missing when the app was created by another copy of `@nestjs/core`, as in a monorepo with two versions of NestJS */
  constructor(@Optional() @Inject(HttpAdapterHost) host?: HttpAdapterHost) {
    if (!getRuntime()) return
    if (!host) warn(OTHER_COPY)
    else if (host.httpAdapter) traceHttpAdapter(host.httpAdapter)
  }

  onApplicationShutdown() {
    return flush()
  }
}
