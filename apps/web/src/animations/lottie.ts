/*
 * Builds Lottie files in code. The scenes are small and made of squares and straight lines, so a scene is easier to
 * read and change here than as an export of an animation tool. Any Lottie player can play the result.
 *
 * `paint` is a class of Tailwind CSS, so an animation has the colors of the theme.
 * The units are pixels, and time is in frames.
 */

const FRAMES_PER_SECOND = 60

type Value = number | number[]
/** A value that changes: what it is at each frame. In between it moves like the rest of the app, fast at first. */
type Moves = Record<number, Value>
const isMoving = (value: Value | Moves): value is Moves => typeof value === 'object' && !Array.isArray(value)

const list = (value: Value) => (Array.isArray(value) ? value : [value])

/** Control points of the curve between two frames, as in CSS. */
const FAST_AT_FIRST = { o: { x: [0.25], y: [1] }, i: { x: [0.5], y: [1] } }
const STEADY = { o: { x: [0], y: [0] }, i: { x: [1], y: [1] } }

const property = (value: Value | Moves, curve = FAST_AT_FIRST) =>
  isMoving(value)
    ? {
        a: 1,
        k: Object.entries(value).map(([frame, at]) => ({
          t: Number(frame),
          s: list(at),
          ...curve,
        })),
      }
    : { a: 0, k: value }

type Point = [x: number, y: number]

/** Straight lines from point to point. */
const outline = (points: Point[], closed: boolean) => ({
  ty: 'sh',
  ks: { a: 0, k: { v: points, i: points.map(() => [0, 0]), o: points.map(() => [0, 0]), c: closed } },
})

/** The class replaces this gray, which only shows in other players. */
const GRAY = { a: 0, k: [0.5, 0.52, 0.54, 1] }
const OPAQUE = { a: 0, k: 100 }

type Look = {
  /** Percent. */
  opacity?: Value | Moves
  /** Moves everything by this many pixels to the right and down. */
  shift?: Value | Moves
  /** Shifts at one speed. */
  steady?: boolean
  /** Percent of the size, across and down, from `from`. */
  scale?: Value | Moves
  /** The point that stays in place when it scales. */
  from?: Point
}

const layer = (
  shapes: object[],
  { opacity = 100, shift = [0, 0], steady = false, scale = [100, 100], from = [0, 0] }: Look,
) => ({
  ty: 4,
  ks: {
    o: OPAQUE,
    r: property(0),
    p: property(shift, steady ? STEADY : FAST_AT_FIRST),
    a: property([0, 0]),
    s: property([100, 100]),
  },
  shapes: [
    {
      ty: 'gr',
      it: [
        ...shapes,
        // Placed by the point that stays when it scales
        {
          ty: 'tr',
          p: property(from),
          a: property(from),
          s: property(scale),
          r: property(0),
          o: property(opacity),
        },
      ],
    },
  ],
})

type Layer = ReturnType<typeof layer>

export const area = (paint: `fill-${string}`, points: Point[], look: Look = {}) =>
  layer([outline(points, true), { ty: 'fl', cl: paint, c: GRAY, o: OPAQUE, r: 1 }], look)

export const box = (
  paint: `fill-${string}`,
  [x, y, width, height]: [x: number, y: number, width: number, height: number],
  look?: Look,
) =>
  area(
    paint,
    [
      [x, y],
      [x + width, y],
      [x + width, y + height],
      [x, y + height],
    ],
    { from: [x, y], ...look },
  )

type LineLook = Look & {
  width?: number
  closed?: boolean
  /** How much of the line is drawn, in percent. */
  drawn?: Value | Moves
  dashed?: boolean
}

export const line = (
  paint: `stroke-${string}`,
  points: Point[],
  { width = 2, closed = false, drawn = 100, dashed = false, ...look }: LineLook = {},
) =>
  layer(
    [
      outline(points, closed),
      {
        ty: 'st',
        cl: paint,
        c: GRAY,
        o: OPAQUE,
        w: property(width),
        lc: 1,
        lj: 1,
        ml: 10,
        ...(dashed && {
          d: [
            { n: 'd', v: property(4) },
            { n: 'g', v: property(4) },
            { n: 'o', v: property(0) },
          ],
        }),
      },
      { ty: 'tm', s: property(0), e: property(drawn), o: property(0), m: 1 },
    ],
    look,
  )

type Scene = {
  size: [width: number, height: number]
  frames: number
  /** Only while something is really going on. Everything else plays once and stays on its last frame. */
  loop?: boolean
  /** The frame to show people who prefer less motion. The last one if missing. */
  still?: number
  /** The first one is in front. */
  layers: Layer[]
}

export const scene = ({ size: [w, h], frames, loop = false, still = frames - 1, layers }: Scene) => ({
  loop,
  still,
  data: {
    v: '5.13.0',
    fr: FRAMES_PER_SECOND,
    ip: 0,
    op: frames,
    w,
    h,
    assets: [],
    layers: layers.map((shape, i) => ({ ...shape, ind: i + 1, ip: 0, op: frames, st: 0, sr: 1, bm: 0 })),
  },
})
