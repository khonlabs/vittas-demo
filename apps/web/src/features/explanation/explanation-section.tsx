import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Cause, Cited, ExplanationEvidence, ExplanationState, IssueExplanation } from '@vittas/contracts'
import { sinceDeploy } from '@vittas/core/beginning'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { Ago } from '~/components/ago'
import { Notice } from '~/components/notice'
import { Panel, Section, TextLink } from '~/components/page'
import { Scene } from '~/components/scene'
import { SectionError } from '~/components/states'
import { Button } from '~/components/ui/button'
import { AgainIcon, AiIcon } from '~/icons'
import { AI_PROVIDERS } from '~/lib/ai-providers'
import { api } from '~/lib/api'
import { MIN } from '~/lib/duration'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { Citations } from './citations'
import { Prose } from './prose'

type Attempt = NonNullable<ExplanationState['attempt']>
type Ai = NonNullable<ExplanationState['ai']>

/** The cause that the AI concluded from the evidence. The same on the issue page and the error page. */
export function ExplanationSection({ issueId }: { issueId: string }) {
  const { project } = useScope()
  const canEdit = useCanEdit()
  const query = useQuery(queries.explanation(project, issueId))
  const client = useQueryClient()
  const request = useMutation({
    mutationFn: () => api.requestExplanation(project, issueId),
    meta: { refresh: false },
    onSuccess: (state) => client.setQueryData(queries.explanation(project, issueId).queryKey, state),
    onError: (error) => toast.error(error.message),
  })
  if (query.isPending) return null
  if (query.isError && !query.data)
    return (
      <Section title="AI explanation">
        <SectionError query={query} />
      </Section>
    )

  const { ai, explanation, attempt } = query.data
  if (!ai && !explanation) return canEdit && <NotConnected />
  // Members only read explanations that someone else asked for
  if (!canEdit && !explanation && !attempt) return null
  const waiting = attempt?.status === 'pending'
  const ask = (label: string, primary = false) =>
    ai &&
    canEdit && (
      <Button
        variant={primary ? 'default' : 'outline'}
        size="lg"
        focusableWhenDisabled
        disabled={request.isPending || waiting}
        onClick={() => request.mutate()}
      >
        {primary ? <AiIcon /> : <AgainIcon />} {label}
      </Button>
    )

  return (
    <Section title="AI explanation" actions={explanation && ask('Explain again')}>
      <Panel>
        <div role="status">
          {attempt?.status === 'pending' && <Waiting attempt={attempt} now={query.dataUpdatedAt} />}
          {attempt?.status === 'failed' && (
            <Notice>
              Couldn't explain this issue. {attempt.error} {!explanation && ask('Try again')}
            </Notice>
          )}
          {explanation?.outdated && !attempt && (
            <Notice>
              There is new evidence since this explanation.{canEdit && ' Explain again to include it.'}
            </Notice>
          )}
        </div>
        {explanation && <Explained {...explanation} />}
        {!explanation && !attempt && ai && <Offer ai={ai}>{ask('Explain this issue', true)}</Offer>}
      </Panel>
    </Section>
  )
}

/** Everything else works without it, so only the people who can connect it are told */
const NotConnected = () => (
  <p>
    <AiIcon className="mr-2 inline-block align-[-3px]" />
    <span className="text-muted-foreground">AI can summarize the cause from the evidence.</span>{' '}
    <TextLink to="/organization/ai">Connect AI</TextLink>
  </p>
)

const Offer = ({ ai: { provider, model }, children }: { ai: Ai; children: ReactNode }) => (
  <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 p-5">
    <div className="max-w-[60ch] min-w-0">
      <p>Get the likely cause from the measured evidence. Every statement links to the evidence behind it.</p>
      <p className="mt-1 text-xs text-muted-foreground">
        Sends only the evidence of this issue, and the last logs before an error, to{' '}
        {AI_PROVIDERS[provider].recipient} ({model}). Values in queries, and emails, addresses and long
        numbers in messages, are removed first.
      </p>
    </div>
    {children}
  </div>
)

function Waiting({ attempt, now }: { attempt: Attempt; now: number }) {
  const isSlow = now - attempt.createdAt > 2 * MIN
  return (
    <div className="flex items-center gap-5 p-5 not-last:border-b">
      <Scene name="reading" className="h-16 w-18 shrink-0" />
      <div className="min-w-0">
        <p>{attempt.model} is reading the evidence</p>
        <p className="text-xs text-muted-foreground">
          {isSlow
            ? 'This is taking longer than usual. A self-hosted model without a GPU can need several minutes. Otherwise, check that the worker is running.'
            : 'You can leave this page. The explanation will be here when you come back.'}
        </p>
      </div>
    </div>
  )
}

function Explained({ content, evidence, model, createdAt }: IssueExplanation) {
  const { cause, summary, claims, nextSteps, unknowns } = content
  const list = (items: Cited[]) => (
    <ul className="space-y-3">
      {items.map((item) => (
        <li key={item.text}>
          <Prose text={item.text} />
          <Citations ids={item.evidence} evidence={evidence} />
        </li>
      ))}
    </ul>
  )
  return (
    <div className="p-5">
      <LikelyCause cause={cause} evidence={evidence} />
      <p className="max-w-[72ch] text-base leading-relaxed font-medium text-pretty">
        <Prose text={summary.text} />
        <Citations ids={summary.evidence} evidence={evidence} />
      </p>
      <div className="mt-6 grid gap-x-10 gap-y-6 @4xl:grid-cols-2">
        <Part title="Why it happens">{list(claims)}</Part>
        <div className="space-y-6">
          {nextSteps.length > 0 && <Part title="What to do next">{list(nextSteps)}</Part>}
          {unknowns.length > 0 && (
            <Part title="What the evidence can't tell">
              <ul className="space-y-2 text-muted-foreground">
                {unknowns.map((text) => (
                  <li key={text}>
                    <Prose text={text} />
                  </li>
                ))}
              </ul>
            </Part>
          )}
        </div>
      </div>
      <p className="mt-6 border-t pt-3 text-xs text-muted-foreground">
        Explained by {model} <Ago ts={createdAt} />. Every statement was checked against the evidence, but the
        conclusion can still be wrong. Open the evidence before you change anything.
      </p>
    </div>
  )
}

const CAUSES: Record<Exclude<Cause, 'deploy'>, string> = {
  dependency: 'Another service, a database or the network',
  code: "The app's own code or its data",
  unknown: 'Not clear from the evidence',
}

/** What the AI chose from the causes that the evidence allows. The words around it are ours. */
function LikelyCause({ cause, evidence }: { cause: Cause; evidence: ExplanationEvidence[] }) {
  const deploy = evidence.find((item) => item.type === 'deployment')?.deploy
  const began = evidence.find((item) => item.type === 'occurrences')?.startedAt
  return (
    <p className="mb-2 text-xs text-muted-foreground">
      Likely cause:{' '}
      {cause === 'deploy' && deploy ? (
        <>
          <TextLink to="/deploys/$deployId" params={{ deployId: deploy.id }}>
            Deploy of {deploy.service} {deploy.version}
          </TextLink>
          {began !== undefined && `. The error began ${sinceDeploy(began, deploy)} it was deployed.`}
        </>
      ) : (
        <span className="font-medium text-foreground">{cause !== 'deploy' && CAUSES[cause]}</span>
      )}
    </p>
  )
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="min-w-0">
    <h3 className="mb-2 font-semibold">{title}</h3>
    {children}
  </div>
)
