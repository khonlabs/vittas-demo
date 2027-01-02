/** A Map that forgets its oldest entries, so memory stays constant however long it runs */
export class RecentMap<Value> {
  readonly #entries = new Map<string, Value>()
  #size = 0

  /** `sizeOf` says how much of the limit an entry takes, and has to say the same for as long as it is here */
  constructor(
    private readonly limit: number,
    private readonly sizeOf: (value: Value) => number = () => 1,
  ) {}

  get(key: string) {
    return this.#entries.get(key)
  }

  set(key: string, value: Value) {
    // Delete first so a recently used entry moves to the end and the first one is always the oldest
    this.delete(key)
    this.#entries.set(key, value)
    this.#size += this.sizeOf(value)
    for (const oldest of this.#entries.keys()) {
      if (this.#size <= this.limit) return
      this.delete(oldest)
    }
  }

  delete(key: string) {
    const value = this.#entries.get(key)
    if (value === undefined) return
    this.#entries.delete(key)
    this.#size -= this.sizeOf(value)
  }
}
