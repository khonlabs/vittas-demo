import { ExceptionHandler } from '@nestjs/core/errors/exception-handler.js'
import { recordUncaught, replaceMethod, wrapFunction } from '@vittas/sdk'

/** NestJS catches what goes wrong while the app starts, prints it and ends the process, so it never counts as uncaught. */
export const traceStartup = () =>
  replaceMethod(ExceptionHandler.prototype, 'handle', (handle) =>
    wrapFunction(handle, (call, [error]) => {
      recordUncaught(error, 'NestJS startup')
      return call()
    }),
  )
