import { type AnyFunction, NOTABLE_MS, replaceMethods, startStep, traceFunction } from '@vittas/sdk'
import type { App } from './express'

/** Turning a large object into JSON blocks every other request too, so it has its own step when it takes long */
const startJson = () =>
  startStep({ name: 'write response', layer: 'request', native: 'res.json()', notableMs: NOTABLE_MS })

/** The template engine calls back when it is done, so this puts a callback of ours around the one in `args` */
function startRender(args: unknown[]) {
  const done = args.at(-1)
  if (typeof done !== 'function') return undefined
  const step = startStep({
    name: 'render view',
    layer: 'request',
    native: 'app.render()',
    notableMs: NOTABLE_MS,
  })
  if (!step) return undefined
  args[args.length - 1] = (...result: unknown[]) => {
    step.end(result[0] ?? undefined)
    return step.exit(() => (done as AnyFunction)(...result))
  }
  return step
}

export function traceAnswers(app: App) {
  replaceMethods(app.response, (name, json, inherited) => {
    if (name !== 'json') return undefined
    // The app can replace the inherited one later, and Express gives the answer another parent when this app is put inside another one
    const latest = () => (Object.getPrototypeOf(app.response) as { json: AnyFunction }).json
    return traceFunction(json, startJson, undefined, inherited && latest)
  })
  replaceMethods(app, (name, render) =>
    name === 'render' ? traceFunction(render, startRender, (_, result) => result) : undefined,
  )
}
