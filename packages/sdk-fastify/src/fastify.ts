import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AnyFunction } from '@vittas/sdk'

/** The parts of Fastify that the adapter uses. They are written down here, so the adapter accepts every version. */

export type Request = {
  raw: IncomingMessage
  method: string
  /** Without a url when no route was found */
  routeOptions: { url?: string }
}

export type Reply = {
  raw: ServerResponse
  request: Request
  /** Whether the caller has an answer, or the app gives it without Fastify */
  sent: boolean
  send: (payload: unknown) => unknown
}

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

/** Some hooks also pass on another body or answer */
export type Done = (error?: unknown, value?: unknown) => void

export type RouteOptions = {
  method: string | string[]
  /** With the prefix of the plugin */
  url: string
  handler: AnyFunction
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

type Hooks = { add: (name: string, hook: AnyFunction) => void }

const internalOf = (app: Instance, name: string): unknown => {
  const key = Object.getOwnPropertySymbols(app).find(({ description }) => description === `fastify.${name}`)
  return key && Reflect.get(app, key)
}

/**
 * `@fastify/otel` and Sentry replace `addHook`, and every hook that it gets is then a span in what the app sends.
 * A hook of the SDK is nothing that the app did, so it goes where Fastify itself keeps them.
 * Plugins that are there already have a list of their own, which only `addHook` knows how to reach.
 */
export function addOwnHook(app: Instance, name: string, hook: AnyFunction) {
  const hooks = internalOf(app, 'hooks') as Hooks | undefined
  const plugins = internalOf(app, 'children') as unknown[] | undefined
  if (hooks && !plugins?.length) hooks.add(name, hook)
  else app.addHook(name, hook)
}
