import { hasPart } from './answer-start'

type Watch = {
  /** The server takes a part that is not empty */
  part: () => void
  /** There is nothing left, it broke, or the caller has left */
  over: (error?: unknown) => void
}

/** The same answer with a body that tells how far it is. The app is asked for a part only when the server wants one, as without this. */
export function watchBody(response: Response, { part, over }: Watch): Response {
  const reader = response.body!.getReader()
  const watched = new ReadableStream(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read()
          if (done) {
            over()
            return controller.close()
          }
          if (hasPart(value)) part()
          controller.enqueue(value)
        } catch (error) {
          over(error)
          controller.error(error)
        }
      },
      cancel(reason) {
        over()
        return reader.cancel(reason)
      },
    },
    { highWaterMark: 0 },
  )
  return new Response(watched, response)
}
