import {
  type AnyFunction,
  NOTABLE_MS,
  replaceMethods,
  startStep,
  traceCall,
  wrapFunction,
} from '@vitthas/sdk'
import type { App } from './express'

/** Turning a large object into JSON blocks every other request too, so it has its own step when it takes long */
const traceJson = (json: AnyFunction) =>
  wrapFunction(json, (call) =>
    traceCall(
      startStep({ name: 'write response', layer: 'request', native: 'res.json()', notableMs: NOTABLE_MS }),
      call,
    ),
  )

/** The template engine calls back when it is done */
const traceRender = (render: AnyFunction) =>
  wrapFunction(render, (call, args) => {
    const done: unknown = args.at(-1)
    const step =
      typeof done === 'function'
        ? startStep({ name: 'render view', layer: 'request', native: 'app.render()', notableMs: NOTABLE_MS })
        : undefined
    if (!step) return call()
    const finish = (error: unknown, html: unknown) => {
      step.end(error ?? undefined)
      return step.exit(() => (done as AnyFunction)(error, html))
    }
    return step.run(() => call([...args.slice(0, -1), finish]))
  })

export function traceAnswers(app: App) {
  replaceMethods(app.response, (name, method) => (name === 'json' ? traceJson(method) : undefined))
  replaceMethods(app, (name, method) => (name === 'render' ? traceRender(method) : undefined))
}
