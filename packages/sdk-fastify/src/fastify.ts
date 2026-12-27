import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AnyFunction } from '@vitthas/sdk'

/** The parts of Fastify that the adapter uses. They are written down here, so the adapter accepts every version. */

export type Request = {
  raw: IncomingMessage
  method: string
  /** Without a url when no route was found */
  routeOptions: { url?: string }
}

export type Reply = { raw: ServerResponse; request: Request }

/** The hooks that a request passes, in this order. The last argument is always a callback, also for async functions, which ignore it. */
export const HOOKS = [
  'onRequest',
  'preParsing',
  'preValidation',
  'preHandler',
  'preSerialization',
  'onSend',
  'onError',
  'onResponse',
] as const

export type HookName = (typeof HOOKS)[number]

export const isRequestHook = (name: string): name is HookName => HOOKS.some((hook) => hook === name)

export type Done = (error?: unknown) => void

export type RouteOptions = Partial<Record<HookName, AnyFunction | AnyFunction[]>> & {
  handler: AnyFunction
  errorHandler?: AnyFunction
  /** Of the plugin that added the route */
  prefix?: string
}

/** The app or a plugin. A plugin inherits everything from the app that it was registered in. */
export type Instance = {
  /** Empty in the app itself */
  prefix: string
  addHook: (name: string, hook: AnyFunction) => Instance
  setErrorHandler: (handler: AnyFunction) => Instance
  setNotFoundHandler: (options: unknown, handler?: AnyFunction) => Instance
  decorateReply: (name: string, value: unknown, ...rest: unknown[]) => Instance
}
