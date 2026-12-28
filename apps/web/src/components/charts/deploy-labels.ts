/** In pixels: what the icon, the space around the text and " +9" take, one letter, the most a label may take, and the least that still shows a version */
const FRAME = 56
const LETTER = 7.25
const MOST = 208
const LEAST = 80

type Marked = {
  /** Pixels from the left edge of the chart */
  at: number
  label: string
}

export type DeployLabel<Item extends Marked> = {
  at: number
  size: number
  /** It ends at the deploy instead of starting there, because the chart ends soon after */
  flip: boolean
  /** The deploy that it names, then the ones that have no room for a label of their own */
  items: [Item, ...Item[]]
}

/** Finds a place for the label of each deploy, oldest first, so that no label covers another one. */
export function placeLabels<Item extends Marked>(deploys: Item[], width: number) {
  const labels: DeployLabel<Item>[] = []
  let taken = 0
  for (const deploy of deploys) {
    const { at, label } = deploy
    const size = Math.min(MOST, FRAME + LETTER * label.length)
    const after = at < taken ? 0 : width - at
    const before = at - taken
    const flip = after < size && before > after
    const room = Math.min(size, flip ? before : after)
    const last = labels.at(-1)
    if (last && room < Math.min(size, LEAST)) last.items.push(deploy)
    else {
      labels.push({ at, size: room, flip, items: [deploy] })
      taken = flip ? at : at + room
    }
  }
  return labels
}
