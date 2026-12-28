import type { Outbox } from './outbox'

/** Making a batch blocks the app for a few milliseconds, and Vittas takes at most 16 MB at a time */
const MAX_ITEMS = 2_048
const MAX_TEXT_LENGTH = 2_000_000
/** The first trace should show up as soon as the user tries a request */
const MAX_AGE_MS = 1_000
/** Enough to see what led to a crash, and little enough to send while the process ends */
const LAST_ITEMS = 512

/** Collects the steps or log lines of an app and posts many of them together */
export class Batches<Item> {
  readonly #outbox: Outbox
  readonly #serialize: (items: Item[]) => Uint8Array | undefined
  #items: Item[] = []
  #textLength = 0
  #timer: NodeJS.Timeout | undefined

  constructor(outbox: Outbox, serialize: (items: Item[]) => Uint8Array | undefined) {
    this.#outbox = outbox
    this.#serialize = serialize
  }

  /** `textLength` is about how large the item is */
  add(item: Item, textLength: number) {
    this.#items.push(item)
    this.#textLength += textLength
    if (this.#items.length >= MAX_ITEMS || this.#textLength >= MAX_TEXT_LENGTH) this.post()
    else this.#postSoon()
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

  post() {
    const items = this.#items
    if (items.length === 0) return
    this.#items = []
    this.#textLength = 0
    this.#outbox.post(() => this.#serialize(items))
  }

  /** The latest items, for when the process ends before another batch can be posted */
  serializeLast() {
    return this.#items.length > 0 ? this.#serialize(this.#items.slice(-LAST_ITEMS)) : undefined
  }
}
