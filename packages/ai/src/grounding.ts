import { isPlace, mentions, namesIn, plain } from './names'
import { isSingular, matches, quantitiesIn, type Quantity, writtenOutIn } from './quantities'

/*
 * Checks that the numbers and names in a text exist in the cited facts. No AI is asked, so the result never changes.
 * What a text says with numbers and names that do exist is checked in `contradictions.ts` and `advice.ts`.
 */

/** The line number in a code location */
const LINE_NUMBER = /:(\d+)\b/g

/** How many people there were is never measured, so a number of requests easily becomes one of users */
const PEOPLE =
  /(?<!\w|\d,)\d+(?:,\d+)*\s+(?:[a-z]+\s+)?(?:users?|customers?|people|persons?|visitors?|clients?)\b/gi

const SUCCESS_STATUSES = [200, 201, 202, 204]

/** Advice can name the status that an app should answer with */
const isHttpStatus = ({ unit, value, decimals }: Quantity) =>
  unit === null && decimals === 0 && ((value >= 400 && value < 600) || SUCCESS_STATUSES.includes(value))

type Options = {
  /** Advice may name a language feature or a library that is not in the evidence, but never a file that does not exist */
  names: 'all' | 'places'
}

/** Numbers and names in `text` that are not in `facts` */
export function inventedIn(text: string, facts: string, { names: checked }: Options): string[] {
  const known = quantitiesIn(facts)
  const lines = new Set([...facts.matchAll(LINE_NUMBER)].map(([, line]) => Number(line)))
  const { names, rest } = namesIn(text)
  const reference = plain(facts)
  const inventedNames = names.filter(
    (name) => (checked === 'all' || isPlace(name)) && !mentions(reference, name),
  )
  const inventedNumbers = quantitiesIn(rest)
    .filter(
      (quantity) =>
        !isSingular(quantity) &&
        !(checked === 'places' && isHttpStatus(quantity)) &&
        !(quantity.unit === null && lines.has(quantity.value)) &&
        !known.some((item) => matches(quantity, item)),
    )
    .map((quantity) => quantity.text)
  const inventedPeople = (rest.match(PEOPLE) ?? []).filter(
    (words) => !mentions(reference, words) && !inventedNumbers.some((number) => words.startsWith(number)),
  )
  const inWords = writtenOutIn(rest).filter((words) => !mentions(reference, words))
  return [...new Set([...inventedNames, ...inventedNumbers, ...inventedPeople, ...inWords])]
}
