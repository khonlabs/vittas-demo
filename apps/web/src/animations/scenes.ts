import { area, box, line, scene } from './lottie'

type Corner = [x: number, y: number]
const square = (x: number, y: number, size: number): Corner[] => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
]

/** The three spans of the logo, 24 px wide. */
const LOGO: Corner[][] = [
  [
    [0, 2],
    [6, 2],
    [8, 6],
    [2, 6],
  ],
  [
    [3, 8],
    [9, 8],
    [11, 12],
    [5, 12],
  ],
  [
    [6, 14],
    [12, 14],
    [18, 2],
    [24, 2],
    [14, 22],
    [10, 22],
  ],
]
const logo = (x: number, y: number) =>
  LOGO.map((span) =>
    area(
      'fill-foreground',
      span.map(([px, py]): Corner => [px + x, py + y]),
    ),
  )

/** An app that has not sent anything, and the way its first request takes to Vitthas. */
const waiting = scene({
  size: [168, 64],
  frames: 150,
  loop: true,
  still: 60,
  layers: [
    ...logo(130, 20),
    line('stroke-input', square(120, 10, 44), { closed: true }),
    box('fill-card', [120, 10, 44, 44]),
    // Three requests on their way, one behind the other
    ...[0, 24, 48].map((start) =>
      box('fill-foreground', [48, 28, 8, 8], {
        shift: { [start]: [0, 0], [start + 90]: [64, 0] },
        steady: true,
        opacity: { 0: 0, [start]: 0, [start + 15]: 100, [start + 75]: 100, [start + 90]: 0 },
      }),
    ),
    line(
      'stroke-axis',
      [
        [48, 32],
        [120, 32],
      ],
      { dashed: true },
    ),
    // The app is a terminal with a cursor
    box('fill-foreground', [12, 20, 10, 4]),
    box('fill-muted-foreground', [12, 28, 18, 4]),
    box('fill-foreground', [12, 36, 6, 6], {
      opacity: { 0: 100, 36: 100, 37: 0, 74: 0, 75: 100, 111: 100, 112: 0 },
    }),
    line('stroke-input', square(4, 10, 44), { closed: true }),
  ],
})

/** Steps of a trace come in, each inside the one before, in the colors of their layers. */
const STEPS: [paint: `fill-${string}`, x: number, width: number][] = [
  ['fill-(--l-request)', 0, 168],
  ['fill-(--l-guard)', 8, 26],
  ['fill-(--l-handler)', 36, 124],
  ['fill-(--l-provider)', 44, 108],
  ['fill-(--l-db)', 52, 40],
  ['fill-(--l-db)', 96, 48],
]
const building = scene({
  size: [168, 64],
  frames: 210,
  loop: true,
  still: 150,
  layers: STEPS.map(([paint, x, width], i) =>
    box(paint, [x, 2 + i * 11, width, 6], {
      scale: { 0: [0, 100], [i * 14]: [0, 100], [i * 14 + 50]: [100, 100] },
      opacity: { 0: 100, 175: 100, 205: 0 },
    }),
  ),
})

/** A light goes down the evidence, and what it has read stays lit. */
const reading = scene({
  size: [72, 64],
  frames: 180,
  loop: true,
  still: 130,
  layers: [
    box('fill-foreground', [0, 4, 72, 2], {
      shift: { 0: [0, 0], 40: [0, 18], 80: [0, 36], 120: [0, 54] },
      opacity: { 0: 100, 120: 100, 140: 0 },
    }),
    ...[0, 1, 2].flatMap((row) => {
      const y = 10 + row * 18
      const read = 18 + row * 40
      const opacity = { 0: 25, [read]: 25, [read + 20]: 100, 155: 100, 178: 25 }
      return [
        box('fill-foreground', [6, y, 10, 10], { opacity }),
        box('fill-muted-foreground', [22, y, [44, 34, 40][row]!, 4], { opacity }),
        box('fill-muted-foreground', [22, y + 6, [26, 38, 20][row]!, 4], { opacity }),
      ]
    }),
  ],
})

/** Every step finished, so there is nothing to do. */
const ok = scene({
  size: [168, 96],
  frames: 100,
  layers: [
    line(
      'stroke-foreground',
      [
        [72, 49],
        [81, 58],
        [97, 39],
      ],
      { width: 5, drawn: { 0: 0, 40: 0, 75: 100 } },
    ),
    line('stroke-foreground', square(60, 24, 48), {
      closed: true,
      width: 3,
      from: [84, 48],
      scale: { 0: [0, 0], 18: [0, 0], 50: [100, 100] },
    }),
    box('fill-card', [60, 24, 48, 48], { from: [84, 48], scale: { 0: [0, 0], 18: [0, 0], 50: [100, 100] } }),
    ...(
      [
        [8, 14, 96],
        [24, 30, 128],
        [40, 46, 100],
        [56, 62, 104],
        [80, 78, 72],
      ] as const
    ).map(([x, y, width], i) =>
      box('fill-axis', [x, y, width, 6], {
        scale: { 0: [0, 100], [i * 6]: [0, 100], [i * 6 + 50]: [100, 100] },
      }),
    ),
  ],
})

/** The way leads to a page that is not there. */
const lost = scene({
  size: [168, 96],
  frames: 150,
  layers: [
    line('stroke-muted-foreground', square(116, 16, 40), {
      closed: true,
      dashed: true,
      opacity: { 0: 0, 70: 0, 85: 100, 100: 20, 115: 100, 130: 20, 145: 100 },
    }),
    line(
      'stroke-foreground',
      [
        [130, 30],
        [142, 42],
      ],
      { width: 3, drawn: { 0: 0, 90: 0, 110: 100 } },
    ),
    line(
      'stroke-foreground',
      [
        [142, 30],
        [130, 42],
      ],
      { width: 3, drawn: { 0: 0, 105: 0, 125: 100 } },
    ),
    line(
      'stroke-axis',
      [
        [48, 60],
        [80, 60],
        [80, 36],
        [108, 36],
      ],
      { drawn: { 0: 0, 10: 0, 80: 100 } },
    ),
    box('fill-foreground', [24, 52, 8, 4]),
    box('fill-muted-foreground', [24, 60, 16, 4]),
    line('stroke-input', square(12, 42, 36), { closed: true }),
    box('fill-card', [12, 42, 36, 36]),
  ],
})

/** The plug tries the socket twice, and comes out again. */
const APART = [0, 0]
const TOUCHING = [30, 0]
const unplugged = scene({
  size: [168, 96],
  frames: 130,
  layers: [
    ...[
      [
        [92, 26],
        [92, 16],
      ],
      [
        [82, 28],
        [76, 20],
      ],
      [
        [102, 28],
        [108, 20],
      ],
    ].map((spark) =>
      line('stroke-critical', spark as Corner[], {
        width: 3,
        opacity: { 0: 0, 77: 0, 78: 100, 95: 100, 115: 0 },
        drawn: { 0: 0, 77: 0, 90: 100 },
      }),
    ),
    ...(
      [
        [-40, 46, 74, 4],
        [34, 34, 24, 28],
        [58, 38, 10, 5],
        [58, 53, 10, 5],
      ] as [number, number, number, number][]
    ).map((part) =>
      box('fill-foreground', part, {
        shift: { 0: APART, 20: TOUCHING, 40: APART, 60: APART, 78: TOUCHING, 110: APART },
      }),
    ),
    box('fill-muted-foreground', [98, 32, 24, 32]),
    box('fill-muted-foreground', [122, 46, 46, 4]),
  ],
})

export const SCENES = { waiting, building, reading, ok, lost, unplugged }
