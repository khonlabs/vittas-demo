import type { ServerResponse } from 'node:http'

const waiting = new WeakMap<ServerResponse, (() => void)[]>()

const runAll = (works: (() => void)[]) => {
  for (const work of works.splice(0)) work()
}

/** Whoever watches the events of an answer calls what this returns when it was sent, or when the connection is lost */
export function watchAnswer(response: ServerResponse) {
  const works: (() => void)[] = []
  waiting.set(response, works)
  return () => runAll(works)
}

/**
 * Runs work once the answer has been sent or the connection is lost, whichever comes first.
 * Node.js warns about more than 10 listeners, and those of the app may be 10 already, so an answer that is watched gets none from us.
 */
export function whenAnswered(response: ServerResponse, work: () => void) {
  if (!waiting.has(response)) {
    const answered = watchAnswer(response)
    response.once('finish', answered).once('close', answered)
  }
  waiting.get(response)!.push(work)
}
