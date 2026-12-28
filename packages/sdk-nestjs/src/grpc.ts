import {
  type AnyFunction,
  contexts,
  type EndStep,
  safely,
  type Step,
  traceCall,
  traceFunction,
  wrapFunction,
} from '@vittas/sdk'
import { isObservable } from 'rxjs'
import { endWithReply, followSubscriber } from './observable'

/** Starts the job of a call from its metadata */
type Start = (...metadata: Parameters<AnyFunction>) => Step | undefined

/** `@GrpcStreamMethod` gets the messages of the caller as an Observable, which arrive in the context of the connection */
const traceStreamMethod = (run: AnyFunction, start: Start) =>
  traceFunction(
    run,
    ([messages, metadata]) => {
      if (isObservable(messages)) followSubscriber(messages)
      return start(metadata)
    },
    endWithReply,
  )

type Emit = (event: string, ...values: unknown[]) => boolean
type StreamCall = { metadata: unknown; emit: Emit }

/** An Error is something that broke. Any other object is what the app tells the caller, such as `{ code: 5, details: 'No such order' }`. */
const breakageIn = (error: unknown) => (error instanceof Error ? error : undefined)

/** `@GrpcStreamCall` gets the call itself and works with its events, long after the method has returned */
const traceStreamCall = (run: AnyFunction, start: Start) =>
  wrapFunction(run, (call, args) => {
    const [stream, answer, ...rest] = args as [StreamCall, EndStep | undefined, ...unknown[]]
    const step = safely(() => start(stream.metadata))
    if (!step) return call()
    // With a callback, the messages of the caller are over before the answer is there
    const over = answer ? ['cancelled'] : ['cancelled', 'finish', 'close']
    const { emit } = stream
    stream.emit = (event, ...values) => {
      if (event === 'error') step.end(breakageIn(values[0]))
      else if (over.includes(event)) step.end()
      return contexts.call(step.context, emit, stream, [event, ...values])
    }
    const answerAndEnd: EndStep = (error, ...values) => {
      step.end(breakageIn(error))
      return answer?.(error, ...values)
    }
    return traceCall(
      step,
      () => call([stream, answer && answerAndEnd, ...rest]),
      (_, result) => result,
    )
  })

/** Handlers whose messages come one by one, by what NestJS calls them in their pattern. The others are like a message of any transport. */
export const GRPC_STREAMS: Record<string, (run: AnyFunction, start: Start) => AnyFunction> = {
  rx_stream: traceStreamMethod,
  pt_stream: traceStreamCall,
}
