import { Link } from '@tanstack/react-router'
import { EmptyState } from '~/components/states'
import { buttonVariants } from '~/components/ui/button'
import { UsageIcon } from '~/icons'
import { useCanEdit, useProjectIfAny } from '~/lib/scope'

/** `name` is the project or the organization that has no data. */
export function NothingStored({ name }: { name: string }) {
  const canEdit = useCanEdit()
  const connects = useProjectIfAny() !== undefined
  return (
    <EmptyState
      picture={UsageIcon}
      title={<h1>Nothing is stored yet</h1>}
      action={
        canEdit && (
          <Link
            to={connects ? '/settings/connect' : '/projects/new'}
            className={buttonVariants({ size: 'lg', className: 'px-4' })}
          >
            {connects ? 'Connect an app' : 'Create project'}
          </Link>
        )
      }
    >
      This page counts the requests, jobs, errors and spans of {name} from the first trace that arrives.
    </EmptyState>
  )
}
