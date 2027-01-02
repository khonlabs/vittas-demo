import type { AiEvidence, Answer, Basis } from '@vittas/contracts'
import { cn } from 'cn'
import { Citations } from './citations'
import { Prose } from './prose'

/** What a statement rests on when it is not what was measured */
const NOT_MEASURED: Record<Exclude<Basis, 'evidence'>, string> = {
  knowledge: 'General knowledge',
  unknown: 'Not in the evidence',
}

/** The first statement is the answer itself, and the others explain it. Each one says what it rests on. */
export const ChatAnswer = ({ answer, evidence }: { answer: Answer; evidence: AiEvidence[] }) => (
  <div className="space-y-3">
    {answer.statements.map(({ basis, text, evidence: cited }, index) => (
      <p
        key={index}
        className={cn(
          // Labels of evidence are higher than the text, and would touch on lines below each other
          'leading-6.5 text-pretty',
          index === 0 && 'font-medium',
          basis === 'unknown' && 'text-muted-foreground',
        )}
      >
        <Prose text={text} />
        <Citations ids={cited} evidence={evidence} />
        {basis !== 'evidence' && (
          <>
            {' '}
            <span className="inline-flex h-6 items-center border border-dashed border-input px-2 align-middle text-xs font-normal text-muted-foreground">
              {NOT_MEASURED[basis]}
            </span>
          </>
        )}
      </p>
    ))}
  </div>
)
