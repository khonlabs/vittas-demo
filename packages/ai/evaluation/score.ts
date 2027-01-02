import { factsOf } from '../src/facts'
import { type Review, review, type Statements } from '../src/review'
import { ISSUES, type Recording } from './corpus'
import type { Candidate } from './fabrications'

/** One way of checking. Returns true when the statement passes. */
type Check = (candidate: Candidate) => boolean

/** What forcing the answer format alone gives, which is the common approach */
const citesExistingEvidence: Check = ({ statement, subject }) =>
  statement.evidence.length > 0 &&
  statement.evidence.every((id) => subject.evidence.some((item) => item.id === id))

const isSupported: Check = ({ statement, part, subject }) => {
  const fine = { text: 'It failed', evidence: [subject.evidence[0]!.id] }
  const answer: Statements = { summary: fine, claims: [fine], nextSteps: [], unknowns: [] }
  const { supported } = review({ ...answer, [part]: [statement] }, factsOf(subject))
  return !!supported && supported[part].length > 0
}

export const CHECKS: Record<string, Check> = {
  'Cited evidence exists': citesExistingEvidence,
  '**Vittas**': isSupported,
}

type Answered = {
  title: string
  content: Statements
  candidates: Candidate[]
  review: Review<Statements>
}

export const answeredIn = ({ answers }: Recording): Answered[] =>
  answers.flatMap((answer, index) => {
    if (!answer) return []
    const subject = ISSUES[index]!
    const { content } = answer
    return [
      {
        title: subject.title,
        content,
        candidates: [content.summary, ...content.claims].map((statement) => ({
          statement,
          part: 'claims',
          subject,
        })),
        review: review(content, factsOf(subject)),
      },
    ]
  })

/** Every statement about the cause that is already correct, to make wrong ones of */
export const correctIn = (recordings: Recording[]) =>
  recordings
    .flatMap(answeredIn)
    .flatMap(({ candidates }) => candidates)
    .filter(isSupported)

/** How many of the fabricated statements this check catches */
export const caughtBy = (check: Check, candidates: Candidate[]) =>
  candidates.filter((candidate) => !check(candidate)).length
