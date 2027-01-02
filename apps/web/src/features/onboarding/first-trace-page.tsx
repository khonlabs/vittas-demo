import type { Project } from '@vittas/contracts'
import { PageHeader, TextLink } from '~/components/page'
import { useCanEdit } from '~/lib/scope'
import { FirstConnection } from './first-connection'
import { FirstTrace } from './first-trace'

type FirstTracePageProps = {
  project: Project
  /** Shows the page that this one replaces. */
  onDone: () => void
}

/** Replaces every page that needs data until the project receives its first trace, and then leads to that one. */
export function FirstTracePage({ project, onDone }: FirstTracePageProps) {
  const { name, slug, services } = project
  const canEdit = useCanEdit()
  return (
    <div className="mx-auto w-full max-w-2xl">
      {services.length > 0 ? (
        <PageHeader
          title={`${name} is connected`}
          note={
            <>
              Every page has its data from now on.{' '}
              <TextLink to="/" onClick={onDone}>
                Go to overview
              </TextLink>
            </>
          }
        />
      ) : (
        <PageHeader
          title={`${name} has no data yet`}
          note={
            canEdit
              ? 'Follow these steps to connect your app. Every page fills up from there.'
              : 'Every page fills up once an owner or admin connects an app.'
          }
        />
      )}
      {/* The new key belongs to one project. Members can't connect an app themselves. */}
      {canEdit ? <FirstConnection key={project.id} project={project} /> : <FirstTrace project={slug} />}
    </div>
  )
}
