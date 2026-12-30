import {
  type AnyFunction,
  layerOf,
  NOTABLE_MS,
  type RequestLayer,
  safely,
  type Step,
  type StepOptions,
} from '@vittas/sdk'
import { FW, NATIVE } from '@vittas/semantics'
import { ParseError } from 'elysia'
import type { AnyHook, App, ElysiaContext, Hook, Hooks, Route } from './app'
import { addedKeys, type HookLabel, hookLabels } from './hook-names'
import { currentRequest, isStatus, type Role } from './request'
import { isOurs, wrapInRequest } from './wrap'

type Kind = Role & { layer: RequestLayer; native: string; notableMs?: number }

const isAnswer = (value: unknown) => value !== undefined

const KINDS: Record<string, Kind> = {
  request: {
    layer: 'middleware',
    native: NATIVE.elysia.middleware,
    isBeforeBody: true,
    answers: isAnswer,
  },
  // A parser runs for every content type, and mostly finds that the body is not for it
  parse: {
    layer: 'pipe',
    native: 'onParse',
    isBeforeBody: true,
    // Whatever a parser throws, Elysia tells the caller that the body was wrong
    rejects: (error) => new ParseError(error as Error),
    notableMs: NOTABLE_MS,
  },
  transform: { layer: 'pipe', native: 'transform', answers: isStatus },
  beforeHandle: { layer: 'guard', native: NATIVE.elysia.guard, answers: isAnswer },
  afterHandle: {
    layer: 'middleware',
    native: 'onAfterHandle hook',
    answers: isAnswer,
    changesAnswer: true,
  },
  mapResponse: { layer: 'middleware', native: 'mapResponse hook', answers: isAnswer, changesAnswer: true },
  error: { layer: 'middleware', native: 'onError hook', answers: isAnswer },
  afterResponse: { layer: 'middleware', native: 'onAfterResponse hook' },
}

const derive: Kind = { layer: 'middleware', native: NATIVE.elysia.interceptor, answers: isStatus }
const resolve: Kind = { layer: 'guard', native: 'resolve', answers: isStatus }

/** What these return is added to the context. Elysia keeps them with the hooks of another kind, unless a route or macro has them as an option. */
const ADDING: Record<string, Kind> = { derive, mapDerive: derive, resolve, mapResolve: resolve }

const NAMES = [...Object.keys(KINDS), ...Object.keys(ADDING)]

/** An empty function, so that Elysia finds nothing to prepare for it */
const mark = () => {}

const asList = (hooks: unknown) => (Array.isArray(hooks) ? hooks : hooks ? [hooks] : []) as AnyHook[]

/** Puts ours around the hooks in an object, and returns those that changed. Hooks that have ours already stay as they are. */
export type TraceHooks = (hooks: Hooks) => Hooks

export function hookTracer(app: App): TraceHooks {
  const labelOf = hookLabels(app)

  function traceFunction(kind: string, hook: Hook): AnyFunction {
    const adds = ADDING[hook.subType ?? kind]
    const { layer, native, notableMs, ...role } = adds ?? KINDS[kind]!
    let label: HookLabel | undefined
    let step: StepOptions | undefined
    const nameOf = ({ name, adds, module }: HookLabel) =>
      name ?? (adds ? `${native} ${adds}` : module ? `${module} ${native}` : native)
    const stepOf = (known: HookLabel): StepOptions => ({
      name: nameOf(known),
      layer: known.name ? layerOf(known.name, layer) : layer,
      native,
      notableMs,
      attributes: known.module ? { [FW.module]: known.module } : undefined,
    })
    return wrapInRequest(hook.fn, ([argument]) => {
      const context = argument as ElysiaContext
      const request = currentRequest()
      if (!request || (kind === 'error' && request.isUpgraded)) return undefined
      if (kind === 'error') safely(() => request.failed(context.error))
      // Plugins and macros are complete only once the app runs
      const known = (label ??= labelOf(hook))
      // The first run shows what a `derive` without a name is for
      const learn = (value: unknown, current: Step) => {
        if (isStatus(value)) return
        known.adds = addedKeys(value, hook)
        step = stepOf(known)
        current.describe(step)
      }
      const returned = adds && !known.name && known.adds === undefined ? learn : undefined
      step ??= stepOf(known)
      return request.call(role, step, context, returned)
    })
  }

  /** Elysia reads a function in another way than an object with one, so each stays what it is */
  function traceHook(kind: string, hook: AnyHook): AnyHook {
    if (typeof hook === 'function') return isOurs(hook) ? hook : traceFunction(kind, { fn: hook })
    const fn = typeof hook === 'object' ? hook?.fn : undefined
    return typeof fn === 'function' && !isOurs(fn)
      ? { ...(hook as Hook), fn: traceFunction(kind, hook as Hook) }
      : hook
  }

  return (hooks) => {
    const traced: Hooks = {}
    for (const kind of NAMES) {
      const own = hooks[kind]
      if (Array.isArray(own)) traced[kind] = own.map((hook: AnyHook) => traceHook(kind, hook))
      else if (own) traced[kind] = traceHook(kind, own as AnyHook)
    }
    return traced
  }
}

const isMark = (hook: AnyHook) => typeof hook === 'object' && marks.has(hook?.fn as AnyFunction)
const marks = new WeakSet<AnyFunction>()

/** Elysia checks the schemas after the last `transform`, so one of ours tells when that starts */
export function markCheck({ transform }: Hooks, routeOf: () => Route | undefined): Hooks {
  const fn = wrapInRequest(mark, ([context]) => {
    const route = routeOf()
    if (route) currentRequest()?.check(route, context as ElysiaContext)
    return undefined
  })
  marks.add(fn)
  // A plugin that uses the SDK too has left its own
  return { transform: [...asList(transform).filter((hook) => !isMark(hook)), { fn }] }
}
