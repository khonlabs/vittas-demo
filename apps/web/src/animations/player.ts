import player from 'lottie-web/build/player/lottie_light'
import { SCENES } from './scenes'

export type SceneName = keyof typeof SCENES

/** Plays a scene in this element. Returns the function that takes it away again. */
export function play(container: Element, name: SceneName, still: boolean) {
  const { data, loop, still: frame } = SCENES[name]
  const animation = player.loadAnimation({
    container,
    renderer: 'svg',
    loop,
    autoplay: !still,
    // The player changes what it gets
    animationData: structuredClone(data),
  })
  if (still) animation.goToAndStop(frame, true)
  return () => animation.destroy()
}
