import type { Issue } from '@vitthas/contracts'
import { TextLink } from '~/components/page'
import { AgainIcon, DeployIcon } from '~/icons'
import { dateTime, time } from '~/lib/format'

/** When this issue started or came back, and which deploy probably caused it. */
export function Origin({
  issue: { suspectDeploy: deploy, firstSeen, reopenedAt },
}: {
  issue: Pick<Issue, 'suspectDeploy' | 'firstSeen' | 'reopenedAt'>
}) {
  if (!deploy && !reopenedAt) return null
  const Icon = deploy ? DeployIcon : AgainIcon
  return (
    <p className="mb-8 flex items-start gap-3 bg-critical-soft px-4 py-3 text-critical-ink">
      <Icon className="mt-0.5" />
      <span>
        {reopenedAt
          ? `Resolved before, but it came back on ${dateTime(reopenedAt)}`
          : `First seen on ${dateTime(firstSeen)}`}
        {deploy && (
          <>
            {' '}
            after{' '}
            <TextLink
              to="/deploys/$deployId"
              params={{ deployId: deploy.id }}
              className="text-inherit underline"
            >
              {deploy.service} {deploy.version}
            </TextLink>{' '}
            was deployed at {time(deploy.ts)}
          </>
        )}
        .
      </span>
    </p>
  )
}
