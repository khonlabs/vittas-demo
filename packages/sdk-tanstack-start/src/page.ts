import { createRequire } from 'node:module'
import {
  type AnyFunction,
  contexts,
  endWhenSettled,
  failEntry,
  replaceMethod,
  safely,
  startStep,
  type Step,
  wrapFunction,
} from '@vittas/sdk'
import ReactDOMServer from 'react-dom/server'
import { intendedStatus } from './intended'
import { currentRequest } from './request'

/** The options of `renderToReadableStream()` and `renderToPipeableStream()` that say how it went */
type Options = { onError?: AnyFunction; onAllReady?: AnyFunction; onShellError?: AnyFunction }
type Readable = ReadableStream & { allReady: Promise<void> }

/** Loaders can use React as well, such as to write an email, and that is not the page */
function startPage() {
  const request = currentRequest()
  if (!request?.isDrawing) return undefined
  return startStep({ name: `page ${request.route ?? 'not found'}`, layer: 'handler', native: 'React render' })
}

/**
 * React sends the rest of the page when one part of it fails, with status 200, and only tells this function.
 * It is told as well when the caller leaves, which is nobody's mistake.
 */
function watchErrors(page: Step, onError: AnyFunction | undefined) {
  const request = currentRequest()!
  const { signal } = request
  return function (this: unknown, ...args: unknown[]) {
    safely(() => {
      const [error] = args
      if (signal?.aborted || intendedStatus(error)) return
      request.drawError ??= error
      contexts.with(page.context, () => failEntry(request.reportOf(error)))
    })
    // What React does by itself, and leaves to this function as soon as there is one
    return (onError ?? console.error).apply(this, args as []) as unknown
  }
}

const endingWith = (page: Step, listener: AnyFunction | undefined) =>
  function (this: unknown, ...args: unknown[]) {
    page.end()
    return listener?.apply(this, args) as unknown
  }

/** What the page loads while it is drawn belongs to it, and it is drawn when its last part is */
const traceReadable = (render: AnyFunction) =>
  wrapFunction(render, (call, [children, options]) => {
    const page = safely(startPage)
    if (!page) return call()
    const watched: Options = { ...options, onError: watchErrors(page, (options as Options)?.onError) }
    const end = () => page.end()
    const drawing = page.run(() => call([children, watched])) as Promise<Readable>
    drawing.then(({ allReady }) => allReady.then(end, end), end)
    return drawing
  })

/** The same for React on Node.js, which has only this one before React 19.2 */
const tracePipeable = (render: AnyFunction) =>
  wrapFunction(render, (call, [children, options]) => {
    const page = safely(startPage)
    if (!page) return call()
    const { onError, onAllReady, onShellError } = (options ?? {}) as Options
    const watched: Options = {
      ...options,
      onError: watchErrors(page, onError),
      onAllReady: endingWith(page, onAllReady),
      onShellError: endingWith(page, onShellError),
    }
    return page.run(() => call([children, watched]) as unknown)
  })

/** For apps that send their pages in one piece, with `defaultRenderHandler` */
const traceString = (render: AnyFunction) =>
  wrapFunction(render, (call) => {
    const page = safely(startPage)
    if (!page) return call()
    try {
      return endWhenSettled(page, page.run(call) as unknown)
    } catch (error) {
      page.end(currentRequest()!.reportOf(error))
      throw error
    }
  })

/** With `vite dev` on Bun, Vite gives this file React for Node.js, while the router loads the one for Bun */
const loadedByBun = () =>
  process.versions.bun && process.env.TSS_DEV_SERVER === 'true'
    ? [createRequire(import.meta.url)('react-dom/server') as typeof ReactDOMServer]
    : []

/** Start calls these on the module of React each time, and nothing else says when a page is drawn or what went wrong in it */
export function tracePages() {
  for (const module of [ReactDOMServer, ...loadedByBun()]) {
    replaceMethod(module, 'renderToReadableStream', traceReadable)
    replaceMethod(module, 'renderToPipeableStream', tracePipeable)
    replaceMethod(module, 'renderToString', traceString)
  }
}
