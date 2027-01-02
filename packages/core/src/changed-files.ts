/**
 * Whether a deploy changed the file of a stack frame. A frame names the file as the process sees it, such as `src/orders.ts`,
 * and CI names it from the root of the repository, such as `apps/api/src/orders.ts`, so the shorter one is the end of the other.
 */
export function wasChanged(file: string, filesChanged: string[]) {
  const frame = file.replace(/^(\.{0,2}\/)+/, '')
  return filesChanged.some((changed) => {
    const [short, long] = frame.length < changed.length ? [frame, changed] : [changed, frame]
    return short !== '' && (long === short || long.endsWith(`/${short}`))
  })
}
