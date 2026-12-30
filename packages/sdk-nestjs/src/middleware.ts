import type { ServerResponse } from 'node:http'
import { Stream } from 'node:stream'
import { StreamableFile, type Type } from '@nestjs/common'
import type { AbstractHttpAdapter } from '@nestjs/core'
import { REQUEST_METHOD_MAP } from '@nestjs/core/helpers/router-method-factory.js'
import { isMiddlewareClass } from '@nestjs/core/middleware/utils.js'
import {
  type AnyFunction,
  contexts,
  layerOf,
  type Next,
  NOTABLE_MS,
  originalOf,
  replaceMethod,
  replaceMethods,
  safely,
  setError,
  setRoute,
  startStep,
  traceCall,
  traceMiddleware,
} from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import { wrapMethod } from './methods'
import { classNameOf, nameOf } from './names'
import { endWithResult } from './observable'

/** The body parsers that NestJS adds itself, which run on every request even without a body */
const PARSERS = ['jsonParser', 'urlencodedParser']

type Middleware = (request: unknown, response: ServerResponse, next: Next) => unknown

/** A guard can call a middleware itself, with nothing for an answer or with the reply of Fastify */
const isResponse = (response: Partial<ServerResponse> | undefined) => typeof response?.once === 'function'

export function traceMiddlewareFunction(middleware: Middleware, name: string) {
  const step = {
    name: name || 'anonymous middleware',
    layer: layerOf(name, 'middleware'),
    native: NATIVE.nestjs.middleware,
    notableMs: name && !PARSERS.includes(name) ? undefined : NOTABLE_MS,
  }
  return wrapMethod(middleware, (call, [request, response, next]) =>
    isResponse(response)
      ? traceMiddleware(startStep(step), response, next, (leave) => call([request, response, leave]))
      : traceCall(startStep(step), call),
  )
}

/** Classes whose `use = (req, res, next) => {}` is made with every instance, such as the one of nestjs-cls */
const arrowClasses = new WeakSet<object>()

/** NestJS wraps function middleware in a class without a name, so it has to be wrapped before that */
export function traceConsumerMiddleware(middleware: AnyFunction | Type) {
  if (!isMiddlewareClass(middleware))
    return traceMiddlewareFunction(middleware as AnyFunction, middleware.name)
  if (!('use' in middleware.prototype)) arrowClasses.add(middleware)
  // A module can also list its middleware as a provider, which would make it a step of its own
  replaceMethod(middleware.prototype, 'use', (use) =>
    traceMiddlewareFunction(originalOf(use), classNameOf(middleware)),
  )
  return middleware
}

export const isArrowMiddleware = (type: unknown) => typeof type === 'function' && arrowClasses.has(type)

export const traceArrowMiddleware = (instance: object) =>
  replaceMethod(instance, 'use', (use) => traceMiddlewareFunction(use, nameOf(instance)))

const isMiddleware = (value: unknown): value is Middleware =>
  // Error handlers take 4 arguments and run after something has already failed
  typeof value === 'function' && value.length <= 3

const ROUTE_METHODS = new Set<string>(Object.values(REQUEST_METHOD_MAP))

/**
 * NestJS and Fastify end the answer themselves when a file or a stream breaks in the middle, and tell nobody.
 * They listen for the error too, so one more listener does not keep it from ending the process.
 */
function watchStream(body: unknown) {
  const stream = body instanceof StreamableFile ? body.getStream() : body
  if (!(stream instanceof Stream) || !stream.listenerCount('error')) return
  stream.once('error', contexts.bind(contexts.active(), setError))
}

/** Turning a large object into JSON blocks every other request too, so it has its own step when it takes long */
const ANSWERS: Record<string, string> = { reply: 'write response', render: 'render view' }

function traceAnswer(answer: AnyFunction, method: string, name: string) {
  const step = {
    name,
    layer: 'request',
    native: `HTTP adapter ${method}`,
    notableMs: NOTABLE_MS,
  } as const
  return wrapMethod(answer, (call, [, body]) => {
    const result = traceCall(startStep(step), call, endWithResult)
    safely(() => watchStream(body))
    return result
  })
}

const traceRoute = (register: AnyFunction) =>
  wrapMethod(register, (call, args) => {
    const [path, handler] = args
    if (args.length !== 2 || typeof path !== 'string' || typeof handler !== 'function') return call()
    return call([
      path,
      wrapMethod(handler, (handle) => {
        setRoute(path)
        return handle()
      }),
    ])
  })

/** Middleware added with `app.use()` and every route pass through this adapter, whether Express or Fastify is underneath */
export function traceHttpAdapter(adapter: AbstractHttpAdapter) {
  replaceMethods(adapter, (method, original) => {
    if (method === 'use') {
      return wrapMethod(original, (call, args) =>
        call(args.map((arg) => (isMiddleware(arg) ? traceMiddlewareFunction(arg, arg.name) : arg))),
      )
    }
    const answer = ANSWERS[method]
    if (answer) return traceAnswer(original, method, answer)
    return ROUTE_METHODS.has(method) ? traceRoute(original) : undefined
  })
}
