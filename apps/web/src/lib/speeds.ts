import { useAdvanced } from './view'

/** The three numbers that say how long requests take. Not everyone knows percentiles, so Normal says what they mean. */
export type Speed = 'p50' | 'p95' | 'p99'

const NAMES: Record<Speed, { normal: string; advanced: string; color: string }> = {
  p50: { normal: 'Typical', advanced: 'p50', color: 'var(--time-typical)' },
  p95: { normal: 'Slowest 5%', advanced: 'p95', color: 'var(--time)' },
  p99: { normal: 'Slowest 1%', advanced: 'p99', color: 'var(--time-worst)' },
}

export const speedColor = (speed: Speed) => NAMES[speed].color

/** What a speed is called in this view. */
export function useSpeedName() {
  const advanced = useAdvanced()
  return (speed: Speed) => NAMES[speed][advanced ? 'advanced' : 'normal']
}
