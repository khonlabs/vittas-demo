import { warn } from './warn'

/** The kinds of data that OpenTelemetry sends, each to its own path */
export type SignalName = 'traces' | 'logs' | 'metrics'

type Problem = {
  /** What was answered, if anything was */
  status: number | undefined
  message: string
  /** The other kinds of data cannot get through either, so there is no point in saying it three times */
  everything: boolean
  /** The same data may get through later */
  passing: boolean
}

const REJECTED_KEY = [401, 403]
/** Some proxies, such as Traefik, answer this while the service behind them restarts */
const NOT_FOUND = 404
const TOO_MANY_REQUESTS = 429
/** A mistake of Vittas, which it would make again with the same data. The numbers after it are about proxies and restarts, up to 530 of Cloudflare. */
const INTERNAL_ERROR = 500

/**
 * Vittas answers, and does not want this batch, such as one that is too large. Others get through before and after it, so nothing has
 * stopped or works again, and the same cause would be said for as long as the app runs.
 */
const isRefusal = ({ everything, passing }: Problem) => !everything && !passing

/** Within the seconds that a restart of Vittas takes. Nobody has to know about those, nor about a connection that broke once. */
const MINOR_FAILURES = 2

/** `status` is missing when nobody answered */
function explain(status: number | undefined, signal: SignalName, target: string): Problem {
  if (status === undefined) {
    return {
      status,
      everything: true,
      passing: true,
      message: `Cannot send data to ${target}. Check that Vittas is running and the address is right. Your app keeps working as usual.`,
    }
  }
  if (REJECTED_KEY.includes(status)) {
    return {
      status,
      everything: true,
      passing: false,
      message: "The API key is wrong or has been revoked. Find the key on your project's Connect page.",
    }
  }
  if (status === TOO_MANY_REQUESTS || status > INTERNAL_ERROR) {
    return {
      status,
      everything: true,
      passing: true,
      message: `Vittas at ${target} is busy or restarting. The data is kept and sent again until it gets through. Your app keeps working as usual.`,
    }
  }
  return {
    status,
    everything: false,
    passing: status === NOT_FOUND,
    message: `${target} answered HTTP ${status} instead of accepting ${signal}`,
  }
}

/** Sending to one receiver. Reports when it starts to fail and when it works again, not on every batch, which would bury the app's own log. */
export class Connection {
  readonly #target: string
  readonly #problems = new Map<SignalName, Problem>()
  /** The statuses of refusals that people were told about */
  readonly #refusals = new Set<number | undefined>()
  /** The kind of data that asks whether Vittas is back, while the others wait for it */
  #asking: ({ signal: SignalName; failures: number } & PromiseWithResolvers<void>) | undefined
  /** How many items found no room since everything worked the last time */
  #lost = 0
  /** Settled for as long as nobody answers */
  #silence = Promise.withResolvers<void>()
  #isSilent = false

  constructor(target: string) {
    this.#target = target
  }

  /** Resolves when nobody answers, also when that is already so */
  get silence() {
    return this.#silence.promise
  }

  /** Nobody answered the last time, so the app should not wait when it ends */
  get isSilent() {
    return this.#isSilent
  }

  becameSilent() {
    this.#isSilent = true
    this.#silence.resolve()
  }

  isAway(signal: SignalName) {
    return this.#isSilent || this.#isFailing(signal)
  }

  #isFailing(signal: SignalName) {
    return this.#problems.has(signal) || [...this.#problems.values()].some(({ everything }) => everything)
  }

  /**
   * Resolves when this kind of data may be sent. A process cannot end while it opens a connection,
   * and when all of them ask on their own whether Vittas is back, one is always about to.
   */
  async turnOf(signal: SignalName) {
    if (this.#asking?.signal !== signal) await this.#asking?.promise
  }

  /** Takes the status that Vittas answered, if it did, and says whether the same data is worth sending again */
  answered(signal: SignalName, status: number | undefined) {
    if (status === undefined) this.becameSilent()
    else if (this.#isSilent) {
      this.#isSilent = false
      this.#silence = Promise.withResolvers()
    }
    const isAccepted = status !== undefined && status >= 200 && status < 300
    const problem = isAccepted ? undefined : explain(status, signal, this.#target)
    if (problem?.everything && problem.passing) {
      this.#asking ??= { signal, failures: 0, ...Promise.withResolvers<void>() }
      if (this.#asking.signal === signal && ++this.#asking.failures > MINOR_FAILURES)
        this.#failed(signal, problem)
      return true
    }
    this.#asking?.resolve()
    this.#asking = undefined
    if (!problem) this.#accepted(signal)
    else if (isRefusal(problem)) this.#refused(problem)
    else this.#failed(signal, problem)
    return problem?.passing ?? false
  }

  #accepted(signal: SignalName) {
    if (!this.#isFailing(signal)) return
    for (const [failing, { everything }] of this.#problems)
      if (failing === signal || everything) this.#problems.delete(failing)
    if (this.#problems.size > 0) return
    const lost = this.#lost
      ? `, and ${this.#lost.toLocaleString('en-US')} steps, lines or numbers are lost`
      : ''
    this.#lost = 0
    warn(`Sending data works again${lost}`)
  }

  #failed(signal: SignalName, problem: Problem) {
    // The same answer for another kind of data has the same cause
    const isSaid = [...this.#problems.values()].some(({ status }) => status === problem.status)
    const isKnown = isSaid || this.#isFailing(signal)
    this.#problems.set(signal, problem)
    if (!isKnown) warn(problem.message)
  }

  #refused({ status, message }: Problem) {
    if (this.#refusals.has(status)) return
    this.#refusals.add(status)
    warn(message)
  }

  dropped(count: number) {
    if (this.#lost === 0)
      warn(
        `More data is waiting for ${this.#target} than the app should keep in memory, so new data is dropped for now`,
      )
    this.#lost += count
  }
}
