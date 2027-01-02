import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type Project, SAMPLE_PROJECT } from '@vittas/contracts'
import { Ago } from '~/components/ago'
import { ConfirmButton } from '~/components/confirm-button'
import { Button, buttonVariants } from '~/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import { useCreateSample } from '~/features/projects/use-create-sample'
import { useDeleteProject } from '~/features/projects/use-delete-project'
import { SampleIcon } from '~/icons'
import { queries } from '~/lib/queries'
import { useCanEdit, useProjectsIn } from '~/lib/scope'

/** Next to the name of a sample project on every page, so nobody takes it for a real system. Leads to connecting a real app. */
export function SampleTag({ project }: { project: Project }) {
  const canEdit = useCanEdit()
  const own = useProjectsIn(project.organizationId).find(({ sample }) => !sample)
  const { data } = useQuery({ ...queries.activity(project.slug), throwOnError: false })
  const create = useCreateSample(project.organizationId)
  const remove = useDeleteProject(project)
  const busy = create.isPending || create.isSuccess || remove.isPending || remove.isSuccess
  const primary = buttonVariants({ className: 'w-full' })
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="outline" size="sm" className="border-dashed font-normal max-sm:px-1.5" />}
      >
        <SampleIcon /> <span className="max-sm:sr-only">Sample data</span>
      </PopoverTrigger>
      <PopoverContent aria-label="Sample data" align="start" className="w-80 gap-4">
        <p className="text-sm">
          <strong className="font-semibold">Nothing here is real.</strong> A simulated shop with a bad deploy,
          a new error and a slow query to look around in.
        </p>
        {/* No new data comes in, so the pages go empty once it is older than the selected range */}
        {data?.lastSeenAt && (
          <p className="text-xs text-muted-foreground">
            Its last request was <Ago ts={data.lastSeenAt} />.
          </p>
        )}
        {own ? (
          <Link to="/" search={{ project: own.slug, service: undefined }} className={primary}>
            Go to {own.name}
          </Link>
        ) : (
          canEdit && (
            <Link to="/projects/new" search={{ organization: project.organizationId }} className={primary}>
              Connect your app
            </Link>
          )
        )}
        {canEdit && (
          <div className="flex gap-2">
            {project.name === SAMPLE_PROJECT && (
              <Button variant="outline" className="flex-1" disabled={busy} onClick={() => create.mutate()}>
                Create a fresh set
              </Button>
            )}
            <ConfirmButton
              variant="outline"
              className="flex-1"
              disabled={busy}
              title="Delete the sample data?"
              description="Your own projects stay as they are, and you can create the sample data again at any time."
              action="Delete sample data"
              onConfirm={() => remove.mutate()}
            >
              Delete
            </ConfirmButton>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
