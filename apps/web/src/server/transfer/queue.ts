/** Work goes one after the other, in the order in which it came. What fails does not stop what comes after it. */
export function createQueue() {
  let last: Promise<unknown> = Promise.resolve()
  return function inTurn<Result>(work: () => Promise<Result>) {
    const turn = last.then(work)
    last = turn.catch(() => {})
    return turn
  }
}
