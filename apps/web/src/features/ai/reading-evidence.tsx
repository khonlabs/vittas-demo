import { Scene } from '~/components/scene'
import { MIN } from '~/lib/duration'

type ReadingEvidenceProps = {
  model: string
  since: number
  /** When the page last heard that there is no answer yet. */
  now: number
}

/** Someone asked, and the AI has not answered yet. */
export const ReadingEvidence = ({ model, since, now }: ReadingEvidenceProps) => (
  <div className="flex items-center gap-5">
    <Scene name="reading" className="h-16 w-18 shrink-0" />
    <div className="min-w-0">
      <p>{model} is reading the evidence</p>
      <p className="text-xs text-muted-foreground">
        {now - since > 2 * MIN
          ? 'This is taking longer than usual. A self-hosted model without a GPU can need several minutes. Otherwise, check that the worker is running.'
          : 'You can leave this page. The answer will be here when you come back.'}
      </p>
    </div>
  </div>
)
