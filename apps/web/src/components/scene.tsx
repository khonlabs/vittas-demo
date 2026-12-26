import { useEffect, useRef } from 'react'
import type { SceneName } from '~/animations/player'
import { useReducedMotion } from '~/hooks/use-reduced-motion'

/** The player is bigger than most pages, and nothing waits for it. */
const loadPlayer = () => import('~/animations/player')

/** A picture that moves. It only decorates, so the text next to it has to say everything. */
export function Scene({ name, className }: { name: SceneName; className: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const still = useReducedMotion()
  useEffect(() => {
    let stop: (() => void) | undefined
    let gone = false
    loadPlayer().then(
      ({ play }) => {
        if (!gone && ref.current) stop = play(ref.current, name, still)
      },
      // Without the player there is only an empty space, and the text next to it
      () => {},
    )
    return () => {
      gone = true
      stop?.()
    }
  }, [name, still])
  return <div ref={ref} aria-hidden className={className} />
}
