import { Link } from '@tanstack/react-router'
import { Button } from '~/components/ui/button'
import { SampleIcon } from '~/icons'
import { useProjectsIn } from '~/lib/scope'
import { useCreateSample } from './use-create-sample'

/** For people who want to see what they get first. Gone once they have real data. */
export function TrySample({ organizationId }: { organizationId: string }) {
  const projects = useProjectsIn(organizationId)
  const create = useCreateSample(organizationId)
  if (projects.some((project) => !project.sample && project.services.length > 0)) return null
  const existing = projects.find((project) => project.sample)
  return (
    <aside className="mt-10 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t pt-6">
      <div className="flex min-w-0 flex-1 basis-72 gap-3">
        <SampleIcon className="mt-0.5 size-5" />
        <div>
          <p className="font-medium">Want to see what it does first?</p>
          <p className="text-xs text-muted-foreground">
            Explore a sample store with problems to find. You can delete it at any time.
          </p>
        </div>
      </div>
      {existing ? (
        <Button
          variant="outline"
          size="lg"
          className="px-4"
          nativeButton={false}
          render={<Link to="/" search={{ project: existing.slug }} />}
        >
          Open sample data
        </Button>
      ) : (
        <Button
          variant="outline"
          size="lg"
          className="px-4"
          focusableWhenDisabled
          disabled={create.isPending || create.isSuccess}
          onClick={() => create.mutate()}
        >
          Try the sample data
        </Button>
      )}
    </aside>
  )
}
