import { safely } from '@vittas/sdk'
import { type Context, isRouter } from './koa'
import type { RequestState } from './request'
import { stateOf } from './states'
import { timeRouter } from './timing'

const keep = (context: Context, key: PropertyKey, value: unknown) =>
  Object.defineProperty(context, key, { value, configurable: true, enumerable: true, writable: true })

/** The app can have a getter of its own there, which is left alone */
const isGetter = (contexts: Context, key: keyof Context) =>
  Reflect.getOwnPropertyDescriptor(contexts, key)?.get !== undefined

/** What the app itself puts on the context of all requests is one of its fields, as before */
const show = (contexts: Context, key: keyof Context) =>
  Reflect.defineProperty(contexts, key, { enumerable: true })

/** Calls `onPut` with everything that is put on the context of a request, where it becomes a field of that context as before */
function watch<K extends 'router' | 'mountPath'>(
  contexts: Context,
  key: K,
  onPut: (state: RequestState, value: NonNullable<Context[K]>) => void,
) {
  if (isGetter(contexts, key)) return
  let ofAll = contexts[key]
  const put = (state: RequestState, value: Context[K]) => {
    state.put[key] = value
    if (value) safely(() => onPut(state, value))
  }
  const field: PropertyDescriptor & ThisType<Context> = {
    get() {
      return stateOf(this)?.put[key]
    },
    set(value: Context[K]) {
      const state = stateOf(this)
      if (state && Object.hasOwn(this, key)) put(state, value)
      else keep(this, key, value)
    },
    configurable: true,
    enumerable: true,
  }
  Reflect.defineProperty(contexts, key, {
    get: () => ofAll,
    set(this: Context, value: Context[K]) {
      const state = stateOf(this)
      if (this === contexts) {
        ofAll = value
        show(contexts, key)
      } else if (state) {
        Object.defineProperty(this, key, field)
        put(state, value)
      } else keep(this, key, value)
    },
    configurable: true,
    enumerable: Object.hasOwn(contexts, key),
  })
}

/** Libraries such as `koa-onerror` put their own here, also after the SDK. They get the one before it, and only Koa gets the one that looks at the error. */
function watchErrors(contexts: Context) {
  if (isGetter(contexts, 'onerror')) return
  let { onerror } = contexts
  const onErrorSeen: Context['onerror'] = function (this: Context, error) {
    if (error) safely(() => stateOf(this)?.answerError(error))
    return onerror.call(this, error)
  }
  Reflect.defineProperty(contexts, 'onerror', {
    get(this: Context) {
      return stateOf(this) ? onErrorSeen : onerror
    },
    set(this: Context, latest: Context['onerror']) {
      if (this === contexts) {
        onerror = latest
        show(contexts, 'onerror')
      } else keep(this, 'onerror', latest)
    },
    configurable: true,
    enumerable: Object.hasOwn(contexts, 'onerror'),
  })
}

/**
 * Follows requests by what is put on their contexts, which all inherit from this one.
 * Every router says there that it works on the request, wherever the app has that router.
 */
export function watchContexts(contexts: Context) {
  watch(contexts, 'mountPath', (state, prefix) => state.mount(prefix))
  watch(contexts, 'router', (state, router) => {
    if (!isRouter(router)) return
    state.whenRouter?.()
    const matched = state.enter(router)
    if (matched) timeRouter(router, matched)
  })
  watchErrors(contexts)
}
