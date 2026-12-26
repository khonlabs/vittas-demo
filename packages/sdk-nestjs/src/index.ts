import 'reflect-metadata'
import { type DynamicModule, Inject, Module, type OnApplicationShutdown } from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'
import {
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  start,
  traceJob,
  traceService,
  type VitthasOptions,
} from '@vitthas/sdk'
import { traceClasses } from './classes'
import { traceClients } from './clients'
import { traceEnhancers } from './enhancers'
import { traceInstances } from './instances'
import { captureLogger } from './logger'
import { traceMessages } from './messages'
import { traceHttpAdapter } from './middleware'
import { traceStartup } from './startup'

export { counter, flush, gauge, histogram, traceJob, traceService, type VitthasOptions }

/**
 * Sends every step of a NestJS app to Vitthas, with its logs and metrics. Add it once to the `imports` of the root module.
 *
 * ```ts
 * @Module({ imports: [VitthasModule.forRoot()] })
 * export class AppModule {}
 * ```
 */
@Module({})
export class VitthasModule implements OnApplicationShutdown {
  static forRoot(options?: VitthasOptions): DynamicModule {
    start('nestjs', options)
    if (getRuntime()) {
      traceClasses()
      traceEnhancers()
      traceInstances()
      traceMessages()
      traceClients()
      captureLogger()
      traceStartup()
    }
    return { module: VitthasModule }
  }

  constructor(@Inject(HttpAdapterHost) { httpAdapter }: HttpAdapterHost) {
    if (getRuntime() && httpAdapter) traceHttpAdapter(httpAdapter)
  }

  onApplicationShutdown() {
    return flush()
  }
}
