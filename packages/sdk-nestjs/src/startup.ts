import { ExceptionHandler } from '@nestjs/core/errors/exception-handler.js'
import { recordUncaught, replaceMethods, wrapFunction } from '@vitthas/sdk'

/** NestJS catches what goes wrong while the app starts, prints it and ends the process, so it never counts as uncaught. */
export const traceStartup = () =>
  replaceMethods(ExceptionHandler.prototype, (name, handle) =>
    name === 'handle'
      ? wrapFunction(handle, (call, [error]) => {
          recordUncaught(error, 'NestJS startup')
          return call()
        })
      : undefined,
  )
