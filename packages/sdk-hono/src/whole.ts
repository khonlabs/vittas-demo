import type { Answer, Context } from './hono'

/** What these answer with is a text that Hono has in memory. `c.body()` also takes streams. */
const WHOLE = ['json', 'text', 'html'] as const

const answers = new WeakSet<Response>()

/** Whether the body is certainly not a stream. Middleware that replaces the answer, such as `compress()`, makes one that is not known here. */
export const isWhole = (response: Response) => answers.has(response)

const note = (response: Response) => {
  answers.add(response)
  return response
}

/** Remembers which answers of this request have their whole body in memory. Only Bun needs it, because `node:http` tells the size by itself. */
export function noteWhole(hono: Context) {
  if (!process.versions.bun) return
  for (const name of WHOLE) {
    const answer = hono[name]
    // An HTML template with something to wait for answers later
    const noted: Answer = (...args) => {
      const response = answer(...args)
      return response instanceof Promise ? response.then(note) : note(response)
    }
    Object.defineProperty(hono, name, { configurable: true, writable: true, value: noted })
  }
}
