import type { ServerResponse } from 'node:http'
import type { AnswerStart } from './answer-start'

/** What is known about an answer while it goes out. It is one entry for both, because a `WeakMap` costs the garbage collector more than anything else here. */
type Watched = { works: (() => void)[]; start?: AnswerStart }

const watched = new WeakMap<ServerResponse, Watched>()

const runAll = ({ works }: Watched) => {
  for (const work of works.splice(0)) work()
}

/**
 * Whoever watches the events of an answer calls what this returns when it was sent, or when the connection is lost.
 * `start` hears when something of it leaves the app.
 */
export function watchAnswer(response: ServerResponse, start?: AnswerStart) {
  const answer: Watched = { works: [], start }
  watched.set(response, answer)
  return () => runAll(answer)
}

export const isWatched = (response: ServerResponse) => watched.has(response)

export const startOf = (response: ServerResponse) => watched.get(response)?.start

/**
 * Runs work once the answer has been sent or the connection is lost, whichever comes first.
 * Node.js warns about more than 10 listeners, and those of the app may be 10 already, so an answer that is watched gets none from us.
 */
export function whenAnswered(response: ServerResponse, work: () => void) {
  if (!isWatched(response)) {
    const answered = watchAnswer(response)
    response.once('finish', answered).once('close', answered)
  }
  watched.get(response)!.works.push(work)
}
