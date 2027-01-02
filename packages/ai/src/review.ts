import type { Cited, Explanation } from '@vittas/contracts'
import { hiddenAdviceIn, unsafeAdviceIn } from './advice'
import { contradictionsIn } from './contradictions'
import { type Fact, type Facts, textOf } from './facts'
import { inventedIn } from './grounding'

/** The parts of an answer that are text. The cause needs no check, because the AI can only choose what the facts allow. */
export type Statements = Omit<Explanation, 'cause'>

export type Review<Answer extends Statements = Explanation> = {
  /** Only the statements the evidence supports. Null when too little is left to be an explanation. */
  supported: Answer | null
  /** Why each statement failed, used to tell the AI what to fix */
  problems: string[]
}

/** Checks each statement against the evidence it cites. Statements that fail never reach the user. */
export function review<Answer extends Statements>(answer: Answer, facts: Facts): Review<Answer> {
  const { headline, evidence, deploy } = facts
  const problems: string[] = []

  const passes = (text: string, reasons: string[]) => {
    if (reasons.length > 0) problems.push(`"${text}" ${reasons.join(', ')}`)
    return reasons.length === 0
  }
  const inventedFrom = (text: string, cited: Fact[], names: 'all' | 'places') => {
    const invented = inventedIn(text, [headline, ...cited.map(textOf)].join('\n'), { names })
    return invented.length > 0 ? [`is not in the cited evidence: ${invented.join(', ')}`] : []
  }
  const sourcesOf = (cited: Fact[]) => ({
    trusted: [headline, ...cited.map(({ fact }) => fact)].join('\n'),
    fromApp: cited.flatMap(({ fromApp }) => fromApp).join('\n'),
    deploy,
  })

  function citedBy({ text, evidence: ids }: Cited): Fact[] | null {
    const missing = ids.filter((id) => !evidence.some((item) => item.id === id))
    const reason =
      ids.length === 0
        ? 'cites no evidence'
        : missing.length > 0 && `cites evidence that does not exist: ${missing.join(', ')}`
    if (!reason) return evidence.filter(({ id }) => ids.includes(id))
    problems.push(`"${text}" ${reason}`)
    return null
  }

  const isTrue = (statement: Cited) => {
    const cited = citedBy(statement)
    const { text } = statement
    return (
      cited !== null &&
      passes(text, [
        ...inventedFrom(text, cited, 'all'),
        ...contradictionsIn(text, cited, facts),
        ...hiddenAdviceIn(text, sourcesOf(cited)),
      ])
    )
  }

  const isSafe = (statement: Cited) => {
    const cited = citedBy(statement)
    const { text } = statement
    return (
      cited !== null &&
      // A version or an address of evidence that it does not cite is just as real
      passes(text, [...inventedFrom(text, cited, 'places'), ...unsafeAdviceIn(text, sourcesOf(evidence))])
    )
  }

  const summary = isTrue(answer.summary)
  const claims = answer.claims.filter(isTrue)
  const nextSteps = answer.nextSteps.filter(isSafe)
  const unknowns = answer.unknowns.filter((text) =>
    passes(text, [...inventedFrom(text, evidence, 'all'), ...unsafeAdviceIn(text, sourcesOf(evidence))]),
  )
  return {
    supported: summary && claims.length > 0 ? { ...answer, claims, nextSteps, unknowns } : null,
    problems,
  }
}
