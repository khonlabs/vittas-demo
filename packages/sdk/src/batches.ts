import { AsyncLocalStorage } from 'node:async_hooks'
import type { Outbox } from './outbox'

/** Making a batch blocks the app for a few milliseconds, and Vittas takes at most 16 MB at a time */
const MAX_ITEMS = 2_048
const MAX_TEXT_LENGTH = 2_000_000
/** The first trace should show up as soon as the user tries a request */
const MAX_AGE_MS = 1_000
/** Enough to see what led to a crash, and little enough to send while the process ends */
const LAST_ITEMS = 512

/** What is done with the items of a batch */
export type Packing<Item> = {
  serialize: (items: Item[]) => Uint8Array | undefined
  /** Gets ready what they need, if that takes time */
  prepare: (items: Item[]) => Promise<void> | undefined
  /** The same for when the process ends and nothing asynchronous runs any more */
  prepareNow: (items: Item[]) => void
}

/** Collects the steps or log lines of an app and posts many of them together */
export class Batches<Item> {
  readonly #outbox: Outbox
  readonly #packing: Packing<Item>
  /** A batch can take a while to get ready, and must not keep the request alive that happens to be running */
  readonly #outside = AsyncLocalStorage.snapshot()
  #items: Item[] = []
  #textLength = 0
  #timer: NodeJS.Timeout | undefined
  #preparing: Promise<void> | undefined

  constructor(outbox: Outbox, packing: Packing<Item>) {
    this.#outbox = outbox
    this.#packing = packing
  }

  /** `textLength` is about how large the item is */
  add(item: Item, textLength: number) {
    this.#items.push(item)
    this.#textLength += textLength
    this.#postInTime()
  }

  #postInTime() {
    if (this.#items.length >= MAX_ITEMS || this.#textLength >= MAX_TEXT_LENGTH) this.post()
    else if (this.#items.length > 0) this.#postSoon()
  }

  #postSoon() {
    if (this.#timer) return
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      // While others wait, one large batch later is better than many small ones
      if (this.#outbox.isEmpty) this.post()
      else this.#postSoon()
    }, MAX_AGE_MS).unref()
  }

  /** What comes in while a batch is made ready goes with the next one, so everything arrives in its order */
  post() {
    if (this.#preparing || this.#items.length === 0) return
    const items = [...this.#items]
    const textLength = this.#textLength
    const ready = this.#outside(() => this.#packing.prepare(items))
    if (!ready) return this.#postFirst(items.length, textLength)
    this.#preparing = ready.then(() => {
      this.#preparing = undefined
      this.#postFirst(items.length, textLength)
      this.#postInTime()
    })
  }

  #postFirst(count: number, textLength: number) {
    const items = this.#items.splice(0, count)
    this.#textLength -= textLength
    this.#outbox.post(items.length, () => this.#packing.serialize(items))
  }

  /** Posts everything that there is now */
  async postAll() {
    await this.#preparing
    this.post()
    await this.#preparing
  }

  /** The latest items, for when the process ends before another batch can be posted */
  serializeLast() {
    const items = this.#items.slice(-LAST_ITEMS)
    if (items.length === 0) return undefined
    this.#packing.prepareNow(items)
    return this.#packing.serialize(items)
  }
}
