import {
  contexts,
  type EndStep,
  endWhenSettled,
  endWhenUsed,
  failureOf,
  safely,
  type Step,
} from '@vittas/sdk'
import { isObservable, Observable, type Observer, Subscriber, type Subscription } from 'rxjs'

/** Passes on what an Observable emits, to where someone subscribed. What the app does with a value there is not part of the step that made it. */
class StepSubscriber<T> extends Subscriber<T> {
  readonly #around = contexts.active()
  readonly #end: EndStep

  constructor(destination: Subscriber<T>, end: EndStep = () => {}) {
    super(destination)
    this.#end = end
    this.add(() => end(undefined))
  }

  protected override _next(value: T) {
    contexts.with(this.#around, super._next, this, value)
  }

  protected override _error(error: unknown) {
    this.#end(failureOf(error))
    contexts.with(this.#around, super._error, this, error)
  }

  protected override _complete() {
    this.#end(undefined)
    contexts.with(this.#around, super._complete, this)
  }
}

/** The work of an Observable starts when someone subscribes, not when it is created */
const observe = <T>(step: Step, source: Observable<T>, end: EndStep) =>
  new Observable<T>((subscriber) => {
    const inside = new StepSubscriber(subscriber, end)
    step.run(() => source.subscribe(inside))
  })

/** Makes an Observable emit in the context of whoever subscribes. It stays the same object, because NestJS keeps something in the one of a gRPC call. */
export function followSubscriber(source: Observable<unknown>) {
  const subscribe = source.subscribe.bind(source) as (observer: Observer<unknown>) => Subscription
  const follow = new Observable((subscriber) => subscribe(new StepSubscriber(subscriber)))
  Reflect.defineProperty(source, 'subscribe', { value: follow.subscribe.bind(follow), configurable: true })
}

/**
 * Subscribing to a Subject starts nothing, because others put the values in. What an operator makes of one is an Observable like any other.
 * Every value that the app returns comes by here, and a strict Proxy throws when it is asked for something it does not know.
 */
function startsWork(value: unknown): value is Observable<unknown> {
  try {
    return isObservable(value) && (!('next' in value) || Boolean((value as { operator?: unknown }).operator))
  } catch {
    return false
  }
}

/** The Observable stays the same object, because the app may keep it, compare it, or have added something to it, such as `connect()` */
function endWhenSubscribed(step: Step, source: Observable<unknown>, end: EndStep) {
  const { subscribe } = source
  endWhenUsed(step, source, end, (begin) => ({
    subscribe: (...observer: Parameters<Observable<unknown>['subscribe']>) =>
      // Every request may get the same Observable, and the work that another one starts is not part of this step
      step.isElsewhere
        ? Reflect.apply(subscribe, source, observer)
        : observe(step, source, begin()).subscribe(...observer),
  }))
}

/** NestJS methods can return an Observable, or a Promise of one, where others return a Promise */
export function endWithResult<T>(step: Step, result: T, endStream: EndStep = (error) => step.end(error)): T {
  if (startsWork(result)) {
    endWhenSubscribed(step, result, endStream)
    return result
  }
  return endWhenSettled(step, result, (error, value) => {
    if (startsWork(value)) endWhenSubscribed(step, value, endStream)
    else step.end(error)
  })
}

/** An Observable that fails is how NestJS answers a message with an error. What went wrong is already recorded where it happened. */
export const endWithReply = <T>(step: Step, result: T) => endWithResult(step, result, () => step.end())

/** A call that starts when someone subscribes to it, and again for every other subscriber */
export const traceSubscription = <T>(start: () => Step | undefined, source: Observable<T>) =>
  new Observable<T>((subscriber) => {
    const step = safely(start)
    return (step ? observe(step, source, (error) => step.end(error)) : source).subscribe(subscriber)
  })
