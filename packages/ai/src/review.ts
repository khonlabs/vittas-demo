import type { Answer, Explanation, Statement } from '@vittas/contracts'
import type { Facts } from './facts'
import { createChecks } from './statements'

/** The parts of an explanation that are text. The cause needs no check, because the AI can only choose what the facts allow. */
export type Statements = Omit<Explanation, 'cause'>

export type Review<Content = Explanation> = {
  /** Only the statements the evidence supports. Null when too little is left to be an answer. */
  supported: Content | null
  /** Why each statement failed, used to tell the AI what to fix */
  problems: string[]
}

/** Checks each statement against the evidence it cites. Statements that fail never reach the user. */
export function review<Content extends Statements>(answer: Content, facts: Facts): Review<Content> {
  const { isTrue, isSafe, isOpen, problems } = createChecks(facts)
  const summary = isTrue(answer.summary)
  const claims = answer.claims.filter(isTrue)
  const nextSteps = answer.nextSteps.filter(isSafe)
  const unknowns = answer.unknowns.filter(isOpen)
  return {
    supported: summary && claims.length > 0 ? { ...answer, claims, nextSteps, unknowns } : null,
    problems,
  }
}

/** The same for the answer to a question. Without its first statement, which answers it, the others make no sense. */
export function reviewAnswer({ statements }: Answer, facts: Facts, asked: string): Review<Answer> {
  const { isTrue, isGeneral, isOpen, problems } = createChecks(facts, asked)
  const passes = (statement: Statement) => {
    switch (statement.basis) {
      case 'evidence':
        return isTrue(statement)
      case 'knowledge':
        return isGeneral(statement)
      case 'unknown':
        return isOpen(statement.text)
    }
  }
  const supported = statements.filter(passes)
  const isAnswered = supported.length > 0 && supported[0] === statements[0]
  return { supported: isAnswered ? { statements: supported } : null, problems }
}
