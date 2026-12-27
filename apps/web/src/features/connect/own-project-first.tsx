import { Link } from '@tanstack/react-router'
import { EmptyState } from '~/components/states'
import { buttonVariants } from '~/components/ui/button'
import { ConnectIcon } from '~/icons'

/** Real traces mixed into the sample data can't be separated again. */
export const OwnProjectFirst = ({ organizationId }: { organizationId: string }) => (
  <div className="border border-dashed">
    <EmptyState
      picture={ConnectIcon}
      title="Connect your app to its own project"
      action={
        <Link
          to="/projects/new"
          search={{ organization: organizationId }}
          className={buttonVariants({ size: 'lg', className: 'px-4' })}
        >
          Create project
        </Link>
      }
    >
      This project only has sample data. Keeping them apart means it never mixes with your real traces.
    </EmptyState>
  </div>
)
