import type { Cited } from '@vittas/contracts'
import { hiddenAdviceIn, unsafeAdviceIn } from './advice'
import { contradictionsIn } from './contradictions'
import { type Fact, type Facts, textOf } from './facts'
import { inventedIn } from './grounding'
import { isInEnglish } from './language'

/**
 * Checks statements against the evidence, each by what it says about itself. `asked` is what the reader wrote,
 * which can be repeated to them, but proves nothing. Every check notes why a statement failed, to tell the AI what to fix.
 */
export function createChecks(facts: Facts, asked = '') {
  const { headline, evidence, deploy } = facts
  const problems: string[] = []

  const passes = (text: string, reasons: string[]) => {
    const all = isInEnglish(text) ? reasons : ['is not in English', ...reasons]
    if (all.length > 0) problems.push(`"${text}" ${all.join(', ')}`)
    return all.length === 0
  }
  const inventedFrom = (text: string, known: string[], names: 'all' | 'places') => {
    const invented = inventedIn(text, [headline, ...known].join('\n'), { names })
    return invented.length > 0 ? [`is not in the cited evidence: ${invented.join(', ')}`] : []
  }
  const sourcesOf = (cited: Fact[], alsoTrusted = '') => ({
    trusted: [headline, alsoTrusted, ...cited.map(({ fact }) => fact)].join('\n'),
    fromApp: cited.flatMap(({ fromApp }) => fromApp).join('\n'),
    deploy,
  })
  const everything = [asked, ...evidence.map(textOf)]

  /** Null when one of them doesn't exist */
  function citedBy({ text, evidence: ids }: Cited): Fact[] | null {
    const missing = ids.filter((id) => !evidence.some((item) => item.id === id))
    if (missing.length === 0) return evidence.filter(({ id }) => ids.includes(id))
    problems.push(`"${text}" cites evidence that does not exist: ${missing.join(', ')}`)
    return null
  }
  function citedByAny(statement: Cited) {
    if (statement.evidence.length > 0) return citedBy(statement)
    problems.push(`"${statement.text}" cites no evidence`)
    return null
  }

  return {
    problems,

    /** About what was measured */
    isTrue(statement: Cited) {
      const cited = citedByAny(statement)
      const { text } = statement
      return (
        cited !== null &&
        passes(text, [
          ...inventedFrom(text, cited.map(textOf), 'all'),
          ...contradictionsIn(text, cited, facts),
          ...hiddenAdviceIn(text, sourcesOf(cited)),
        ])
      )
    },

    /** What to do about what was measured */
    isSafe(statement: Cited) {
      const cited = citedByAny(statement)
      const { text } = statement
      return (
        cited !== null &&
        // A version or an address of evidence that it does not cite is just as real
        passes(text, [
          ...inventedFrom(text, cited.map(textOf), 'places'),
          ...unsafeAdviceIn(text, sourcesOf(evidence)),
        ])
      )
    },

    /** What holds for every app, which needs no evidence, but may not invent a part of this one */
    isGeneral: (statement: Cited) =>
      citedBy(statement) !== null &&
      passes(statement.text, [
        ...inventedFrom(statement.text, everything, 'places'),
        ...unsafeAdviceIn(statement.text, sourcesOf(evidence, asked)),
      ]),

    /** What the evidence can't tell */
    isOpen: (text: string) =>
      passes(text, [
        ...inventedFrom(text, everything, 'all'),
        ...unsafeAdviceIn(text, sourcesOf(evidence, asked)),
      ]),
  }
}
