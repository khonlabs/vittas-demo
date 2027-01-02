type Unit = 'time' | 'ratio' | 'times' | 'count'
export type Quantity = {
  text: string
  /** Where it is in the text */
  start: number
  end: number
  value: number
  decimals: number
  scale: number
  unit: Unit | null
  /** Written as "more than 5 times", which is true when the real value is 5.6 */
  atLeast: boolean
}

/** "18 times slower" compares two values, "ran 18 times" counts something */
const COMPARISON =
  'as|the(?! same)|its|what|slower|faster|longer|shorter|higher|lower|more|fewer|larger|greater|worse'

/** Units can be written in several ways. `scale` turns time into milliseconds so different units compare. */
const UNITS: { pattern: string; unit: Unit; scale: number }[] = [
  { pattern: 'ms|milliseconds?', unit: 'time', scale: 1 },
  { pattern: 'µs|microseconds?', unit: 'time', scale: 0.001 },
  { pattern: 's|secs?|seconds?', unit: 'time', scale: 1000 },
  { pattern: 'mins?|minutes?', unit: 'time', scale: 60_000 },
  { pattern: 'h|hrs?|hours?', unit: 'time', scale: 3_600_000 },
  { pattern: 'd|days?', unit: 'time', scale: 86_400_000 },
  { pattern: '%|percent(?:age points?)?|points?', unit: 'ratio', scale: 1 },
  { pattern: String.raw`x|×|-?fold|times(?=\s+(?:${COMPARISON})\b)`, unit: 'times', scale: 1 },
  { pattern: 'times?|requests?', unit: 'count', scale: 1 },
]
const QUANTITY = new RegExp(
  String.raw`(?<atLeast>\b(?:more than|over|at least)\s+)?(?<![\w.,-])(?<number>\d[\d,]*(?:\.\d+)?)\s*(?:${UNITS.map((u) => `(${u.pattern})`).join('|')})?(?![.:/_-]?\w)`,
  'gi',
)
/** "Ten times" cannot be compared, so the instructions ask for digits and this finds where the AI wrote a word anyway */
const NUMBER_WORD = `(?:${[
  'two|three|four|five|six|seven|eight|nine|ten|eleven|twelve',
  'thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen',
  'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety',
  'half an?|dozen|hundred|thousand|million',
].join('|')})`
const NUMBER_IN_WORDS = String.raw`${NUMBER_WORD}(?:[\s-]+(?:and\s+)?${NUMBER_WORD}){0,4}`
const WRITTEN_OUT = new RegExp(
  String.raw`\b(?:${NUMBER_IN_WORDS}(?:[\s-]+|(?=fold))(?:${UNITS.map((u) => u.pattern).join('|')})(?!\w)|(?:twice as|doubled|tripled|quadrupled|halved)\b)`,
  'gi',
)

/** Rounding is fine unless it changes the meaning: 1.5 times is not 2 times */
const MAX_ROUNDING = 0.1

export const quantitiesIn = (text: string): Quantity[] =>
  [...text.matchAll(QUANTITY)].map((match) => {
    const number = match.groups!.number!.replaceAll(',', '')
    const unit = UNITS.find((_, index) => match[index + 3] !== undefined)
    return {
      text: match[0].trim(),
      start: match.index,
      end: match.index + match[0].length,
      value: Number(number),
      decimals: number.split('.')[1]?.length ?? 0,
      scale: unit?.scale ?? 1,
      unit: unit?.unit ?? null,
      atLeast: match.groups!.atLeast !== undefined,
    }
  })

export const isQuantity = (word: string) => word.replace(QUANTITY, '').trim() === ''

/** Numbers that the text writes as words, such as "ten times" */
export const writtenOutIn = (text: string) => [...text.matchAll(WRITTEN_OUT)].map(([words]) => words)

/** "Over 100 ms" is a fair way to say 166 ms, and "over 160 ms" too, but "over 50 ms" is not */
function roundedDown(actual: number, { value, decimals }: Quantity) {
  let step = 10 ** -decimals
  while (value > 0 && value % (step * 10) === 0) step *= 10
  return Math.floor(actual / step) * step
}

/** Whether a claimed number says the same as a known one, in any unit and rounded */
export function matches(claimed: Quantity, known: Quantity) {
  if (claimed.unit !== null && claimed.unit !== known.unit) return false
  // In "from 2.1 to 4.8 s" the first number has no unit, so it is compared as written
  const actual = claimed.unit === null ? known.value : (known.value * known.scale) / claimed.scale
  if (claimed.unit === null && claimed.decimals === 0) return claimed.value === actual
  if (claimed.atLeast && Math.abs(roundedDown(actual, claimed) - claimed.value) < 1e-9) return true
  const off = Math.abs(actual - claimed.value)
  return off <= 0.5 * 10 ** -claimed.decimals + 1e-9 && off <= actual * MAX_ROUNDING + 1e-9
}

/** "1 query" or "1 request" is a figure of speech, not a measurement */
export const isSingular = ({ value, unit }: Quantity) => value === 1 && (unit === null || unit === 'count')
