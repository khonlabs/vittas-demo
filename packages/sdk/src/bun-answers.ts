import { isOpenEnded } from '@vittas/semantics'
import { type AnyFunction, wrapFunction, wrapMethod } from './wrap-function'

type Notes = {
  /** Streams that the app makes. Bun has others, such as those of a file and of a text, and sends them as what they are, with a type and a length. */
  streams: WeakSet<object>
  /** Answers with a body that the app goes on to make */
  streamed: WeakSet<Response>
  /** Answers with a file or other data of Bun. It sends them in another way once somebody has looked at their headers. */
  files: WeakSet<Response>
}

/** What is replaced stays so when `bun --hot` loads the app again, and when there is a second copy of the SDK */
const KEY = Symbol.for('vittas.answers')
const shared = globalThis as { [KEY]?: Notes }

type Class = new (...args: never[]) => object

/** Hears of every object that a class of the runtime makes. An app can't tell the class from before: `instanceof`, `constructor` and classes that extend it work. */
function noteMade<C extends Class>(original: C, note: (made: InstanceType<C>, args: unknown[]) => void): C {
  const noted: C = new Proxy(original, {
    construct(_, args, newTarget) {
      const made = Reflect.construct(original, args, newTarget === noted ? original : newTarget)
      note(made as InstanceType<C>, args)
      return made
    },
  })
  original.prototype.constructor = noted
  return noted
}

/** What `Bun.serve()` takes as a body next to streams: generators, and functions that return one */
const isGenerator = (body: unknown) =>
  typeof body === 'function' ||
  (typeof body === 'object' &&
    body !== null &&
    !(body instanceof ReadableStream) &&
    Symbol.asyncIterator in body)

/**
 * Notes what the app makes its answers from. Bun tells nobody whether a body is a stream, and asking an answer for its `body` can change
 * the headers that it is sent with.
 */
export function noteAnswers() {
  if (!process.versions.bun || shared[KEY]) return
  const { streams, streamed, files } = (shared[KEY] = {
    streams: new WeakSet(),
    streamed: new WeakSet(),
    files: new WeakSet(),
  })
  globalThis.ReadableStream = noteMade(ReadableStream, (stream) => streams.add(stream))
  globalThis.TransformStream = noteMade(TransformStream, ({ readable }) => streams.add(readable))
  globalThis.Response = noteMade(Response, (response, [body]) => {
    if (body instanceof Blob) files.add(response)
    else if (streams.has(body as object) || isGenerator(body)) streamed.add(response)
  })
  const methods = ReadableStream.prototype as unknown as Record<'pipeThrough' | 'tee', AnyFunction>
  wrapMethod(methods, 'pipeThrough', (original) =>
    wrapFunction(original, (call) => {
      const readable = call() as ReadableStream
      streams.add(readable)
      return readable
    }),
  )
  wrapMethod(methods, 'tee', (original) =>
    wrapFunction(original, (call, _, stream) => {
      const both = call() as ReadableStream[]
      if (streams.has(stream as object)) for (const one of both) streams.add(one)
      return both
    }),
  )
}

export const isFile = (response: Response) => shared[KEY]?.files.has(response) === true

/** Only `fetch` makes an answer with an address. Its body is still on its way. */
const isFetched = (response: Response) => response.url !== ''

/** Whether an answer is sent while the app goes on to make it. An open-ended one is, also when nobody saw how it was made. */
export function isStreamed(response: Response) {
  if (isFile(response)) return false
  if (shared[KEY]?.streamed.has(response)) return true
  if (!isFetched(response) && !isOpenEnded(response.status, response.headers.get('content-type')))
    return false
  // `fetch` decodes what it gets, and Bun then leaves this header out by itself. Inside another stream it would not.
  return response.body !== null && !response.headers.has('content-encoding')
}
