import { Link } from '@tanstack/react-router'
import { cn } from 'cn'
import type { ReactNode } from 'react'
import { PageHeader, Section } from '~/components/page'
import { buttonVariants } from '~/components/ui/button'
import { ConnectIcon, type Icon, LockIcon, OrganizationIcon, PlusIcon, ProjectIcon } from '~/icons'
import { MEASURE_ORDER, MEASURES } from '~/lib/measures'
import { useCurrentUser } from '~/lib/session'

/** For someone who only has an account: the way to go on, and the overview as it will be, so they see what it leads to. */
export function NoOrganization() {
  const { email } = useCurrentUser()
  return (
    <>
      <PageHeader
        title="Create an organization to start"
        note={`It holds your projects and the people who work on them. Does your team use Vittas already? Ask them for an invite link for ${email}.`}
        actions={
          <Link to="/organizations/new" className={buttonVariants({ size: 'lg', className: 'px-4' })}>
            <PlusIcon /> Create organization
          </Link>
        }
      />
      <ol className="grid border-y max-md:divide-y md:grid-cols-3 md:divide-x">
        <Step icon={OrganizationIcon} title="1. Create an organization">
          For your team, or only for yourself.
        </Step>
        <Step icon={ProjectIcon} title="2. Create a project" locked>
          One for all services that work together.
        </Step>
        <Step icon={ConnectIcon} title="3. Connect your app" locked>
          A few lines of code, and the first trace is here.
        </Step>
      </ol>
      <div className="mt-section text-muted-foreground">
        <ul className="grid grid-cols-2 border-y lg:grid-cols-4">
          {MEASURE_ORDER.map((measure) => (
            <li
              key={measure}
              className="h-28 px-3 py-4 max-lg:nth-[n+3]:border-t max-lg:even:border-l sm:px-4 lg:not-first:border-l"
            >
              <p>{MEASURES[measure].label}</p>
              <p className="mt-1 text-2xl font-semibold text-muted-foreground">No data</p>
            </li>
          ))}
        </ul>
        <Section className="mt-section" title="Needs attention">
          <Placeholder>Errors and routes that got slower, with the deploy that started them.</Placeholder>
        </Section>
        <Section className="mt-section" title="Services">
          <Placeholder className="dot-grid h-56">Your services, and what each one calls.</Placeholder>
        </Section>
      </div>
    </>
  )
}

type StepProps = { icon: Icon; title: string; locked?: boolean; children: ReactNode }

const Step = ({ icon: StepIcon, title, locked, children }: StepProps) => (
  <li className={cn('flex gap-3 p-3 md:p-4', locked && 'text-muted-foreground')}>
    <StepIcon className="mt-0.5 size-5 shrink-0" />
    <div className="min-w-0 flex-1">
      <p className={cn('font-medium', locked && 'text-muted-foreground')}>{title}</p>
      <p className="text-xs text-pretty text-muted-foreground">{children}</p>
    </div>
    {locked && <LockIcon aria-label="Not possible yet" className="mt-0.5 size-4 shrink-0" />}
  </li>
)

const Placeholder = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div className={cn('grid h-28 place-items-center border border-dashed p-5 text-center', className)}>
    <p className="bg-background px-2 text-pretty">{children}</p>
  </div>
)
