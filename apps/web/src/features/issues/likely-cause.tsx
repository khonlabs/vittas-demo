import type { Deploy, StackFrame } from '@vitthas/contracts'
import { ChangedFiles } from '~/components/changed-files'
import { ActionLink, Section } from '~/components/page'
import { dateTime } from '~/lib/format'

type LikelyCauseProps = { deploy: Deploy; stack?: StackFrame[] }

/** The deploy that went out right before it started, with what it changed. */
export function LikelyCause({ deploy, stack }: LikelyCauseProps) {
  const { id, service, version, previousVersion, ts, message, commit, author, filesChanged } = deploy
  return (
    <Section
      title="Likely cause"
      note="This deploy went out right before it started."
      actions={
        <ActionLink to="/deploys/$deployId" params={{ deployId: id }}>
          Compare before and after
        </ActionLink>
      }
    >
      <div className="border-l-2 border-foreground pl-4">
        <p className="font-medium break-words">
          {service} {version}
          {message && `: ${message}`}
        </p>
        <p className="text-xs text-muted-foreground">
          {previousVersion && `Replaced ${previousVersion} on `}
          {dateTime(ts)}
          {author && ` by ${author}`}
          {commit && `, commit ${commit}`}
        </p>
        <ChangedFiles files={filesChanged} stack={stack} />
      </div>
    </Section>
  )
}
