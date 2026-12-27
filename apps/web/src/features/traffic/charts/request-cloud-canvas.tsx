import type { Points } from '@vitthas/contracts'
import { useLayoutEffect, useRef } from 'react'
import { useIsDark } from '~/hooks/use-is-dark'

type Dot = { color: string; side: number; alpha: number }

type Props = {
  points: Points
  x: (ts: number) => number
  y: (ms: number) => number
  width: number
  height: number
}

export function RequestCloudCanvas({ points, x, y, width, height }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const dark = useIsDark()

  useLayoutEffect(() => {
    const canvas = ref.current!
    const dpr = window.devicePixelRatio || 1
    canvas.width = width * dpr
    canvas.height = height * dpr
    const ctx = canvas.getContext('2d')!
    const css = getComputedStyle(canvas)
    const color = (name: string) => css.getPropertyValue(name)
    const normal = { color: color('--dot'), side: 3, alpha: 0.75 }
    const failed = { color: color('--critical'), side: 5, alpha: 0.95 }

    const put = (i: number, { color, side, alpha }: Dot) => {
      const size = Math.round(side * dpr)
      ctx.fillStyle = color
      ctx.globalAlpha = alpha
      // Whole pixels keep the edges of the squares sharp
      ctx.fillRect(
        Math.round(x(points.ts[i]) * dpr - size / 2),
        Math.round(y(points.duration[i]) * dpr - size / 2),
        size,
        size,
      )
    }
    // Failed requests go last so nothing covers them
    points.failed.forEach((isFailed, i) => !isFailed && put(i, normal))
    points.failed.forEach((isFailed, i) => isFailed && put(i, failed))
  }, [points, x, y, width, height, dark])

  return (
    <canvas
      ref={ref}
      aria-hidden
      className="pointer-events-none absolute inset-0 animate-in duration-200 fade-in"
      style={{ width, height }}
    />
  )
}
