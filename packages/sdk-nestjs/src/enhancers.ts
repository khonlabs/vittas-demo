import type {
  ArgumentMetadata,
  ArgumentsHost,
  CanActivate,
  ExceptionFilter,
  NestInterceptor,
  PipeTransform,
  Type,
} from '@nestjs/common'
import { MiddlewareBuilder } from '@nestjs/core'
import { BaseExceptionFilterContext } from '@nestjs/core/exceptions/base-exception-filter-context.js'
import { GuardsContextCreator } from '@nestjs/core/guards/guards-context-creator.js'
import { ContextUtils } from '@nestjs/core/helpers/context-utils.js'
import { InterceptorsContextCreator } from '@nestjs/core/interceptors/interceptors-context-creator.js'
import { PipesContextCreator } from '@nestjs/core/pipes/pipes-context-creator.js'
import {
  type AnyFunction,
  endWhenSettled,
  NOTABLE_MS,
  replaceMethod,
  safely,
  startStep,
  traceCall,
  traceFunction,
  wrapFunction,
} from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import { traceConsumerMiddleware } from './middleware'
import { hasClass, nameOf } from './names'
import { endWithReply, endWithResult } from './observable'
import { traceValidation } from './validation'

const { nestjs: native } = NATIVE

/**
 * The same guard, pipe, interceptor or filter with another method. It keeps its class, because NestJS looks for a `ValidationPipe`
 * among the pipes of a route and reads the types in `@Catch()` from the class of a filter.
 */
const withMethod = <T extends object>(enhancer: T, name: keyof T, value: AnyFunction): T =>
  Object.create(enhancer, { [name]: { value } })

function traceGuard(guard: CanActivate) {
  const isNamed = hasClass(guard)
  const step = {
    name: isNamed ? nameOf(guard) : 'anonymous guard',
    layer: 'guard',
    native: native.guard,
    notableMs: isNamed ? undefined : NOTABLE_MS,
  } as const
  return withMethod(guard, 'canActivate', (context) =>
    traceCall(startStep(step), () => guard.canActivate(context), endWithResult),
  )
}

/** `ParseIntPipe param id` says which part of the input failed, because one pipe checks several parts */
function tracePipe(pipe: PipeTransform) {
  const name = nameOf(pipe)
  const transform = traceValidation(pipe)
  return withMethod(pipe, 'transform', (value: unknown, metadata: ArgumentMetadata) => {
    const { type, data } = metadata
    const input = typeof data === 'string' ? `${name} ${type} ${data}` : `${name} ${type}`
    return traceCall(startStep({ name: input, layer: 'pipe', native: native.pipe }), () =>
      transform(value, metadata),
    )
  })
}

/** An interceptor wraps everything after it, so those steps are inside it. One without a class has no name that would explain that. */
function traceInterceptor(interceptor: NestInterceptor) {
  if (!hasClass(interceptor)) return interceptor
  const step = { name: nameOf(interceptor), layer: 'middleware', native: native.interceptor } as const
  return withMethod(interceptor, 'intercept', (context, next) =>
    traceCall(startStep(step), () => interceptor.intercept(context, next), endWithResult),
  )
}

/** A filter may answer with an Observable that fails, which is not a failure of the filter */
function traceFilter(filter: ExceptionFilter) {
  const step = { name: nameOf(filter), layer: 'middleware', native: 'exception filter' } as const
  return withMethod(filter, 'catch', (exception: unknown, host: ArgumentsHost) =>
    traceCall(
      startStep(step),
      // eslint-disable-next-line promise/valid-params -- the method of a filter, not of a Promise
      () => filter.catch(exception, host),
      // Over HTTP nobody subscribes to it, because a filter answers by itself
      host.getType() === 'http' ? endWhenSettled : endWithReply,
    ),
  )
}

/** The function given to `createParamDecorator`, which often reads the user from the session or the database */
function traceParamDecorator(factory: AnyFunction, data: unknown) {
  const step = {
    name: [factory.name || 'param decorator', data].filter((part) => typeof part === 'string').join(' '),
    layer: 'pipe',
    native: 'param decorator',
    notableMs: NOTABLE_MS,
  } as const
  return traceFunction(factory, () => startStep(step))
}

/** Replaces the arguments of a method before calling the original. When that fails, NestJS gets what the app gave. */
const replaceArguments = (target: object, method: string, replace: (args: unknown[]) => unknown[]) =>
  replaceMethod(target, method, (original) =>
    wrapFunction(original, (call, args) => call(safely(() => replace(args)) ?? args)),
  )

/** Replaces what a method returns. When that fails, the app gets what NestJS made. */
const replaceResult = <T>(target: object, method: string, replace: (result: T) => T) =>
  replaceMethod(target, method, (original) =>
    wrapFunction(original, (call) => {
      const result = call()
      return safely(() => replace(result)) ?? result
    }),
  )

const LIST = 'createConcreteContext'

/**
 * Every guard, pipe, interceptor and filter goes through these classes, whether it is set on the app, a controller or a method,
 * so we do not need to know where the app put it. They are the same for HTTP, GraphQL, WebSocket and microservices.
 * NestJS makes the lists of a route once, or for every request when something in them is request-scoped.
 */
export function traceEnhancers() {
  replaceResult<CanActivate[]>(GuardsContextCreator.prototype, LIST, (guards) => guards.map(traceGuard))
  replaceResult<PipeTransform[]>(PipesContextCreator.prototype, LIST, (pipes) => pipes.map(tracePipe))
  replaceResult<NestInterceptor[]>(InterceptorsContextCreator.prototype, LIST, (interceptors) =>
    interceptors.map(traceInterceptor),
  )
  replaceResult<ExceptionFilter | null>(
    BaseExceptionFilterContext.prototype,
    'getFilterInstance',
    (filter) => (typeof filter?.catch === 'function' ? traceFilter(filter) : filter),
  )
  replaceArguments(ContextUtils.prototype, 'getCustomFactory', ([factory, data, ...rest]) => [
    typeof factory === 'function' ? traceParamDecorator(factory as AnyFunction, data) : factory,
    data,
    ...rest,
  ])
  replaceArguments(MiddlewareBuilder.prototype, 'apply', (middleware) =>
    middleware
      .flat()
      .map((item) => (typeof item === 'function' ? traceConsumerMiddleware(item as Type) : item)),
  )
}
