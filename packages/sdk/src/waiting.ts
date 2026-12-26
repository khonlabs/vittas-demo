/** Enough to see what led to a crash, and little enough to send while the process ends */
const MOST = 512

/** What has ended but is not on its way yet, latest last. The usual batches cannot be read, and a crash leaves no time for the next one. */
export class Waiting<Item> {
  readonly #items = new Set<Item>()

  add(item: Item) {
    this.#items.add(item)
    if (this.#items.size <= MOST) return
    const [oldest] = this.#items
    this.#items.delete(oldest!)
  }

  remove(items: Iterable<Item>) {
    for (const item of items) this.#items.delete(item)
  }

  get items() {
    return [...this.#items]
  }
}
