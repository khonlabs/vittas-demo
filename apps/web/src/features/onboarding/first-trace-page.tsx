import { useSuspenseQuery } from '@tanstack/react-query'
import type { Project } from '@vittas/contracts'
import { toast } from 'sonner'
import { PageHeader, TextLink } from '~/components/page'
import { Button } from '~/components/ui/button'
import { useCreateApiKey } from '~/features/connect/use-create-api-key'
import { queries } from '~/lib/queries'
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
      {canEdit ? <Steps key={project.id} project={project} /> : <FirstTrace project={slug} />}
    </div>
  )
}

function Steps({ project: { slug, organizationId } }: { project: Project }) {
  const { data } = useSuspenseQuery(queries.connection(slug))
  const createKey = useCreateApiKey(slug)
  const create = () =>
    createKey.mutate(
      { name: `Key ${data.apiKeys.length + 1}` },
      { onError: (error) => toast.error(error.message) },
    )
  return (
    <FirstConnection
      organizationId={organizationId}
      project={slug}
      endpoint={data.endpoint}
      apiKey={createKey.data?.secret}
      keyHelp={
        !createKey.data && (
          <p className="mt-2 flex flex-wrap items-center gap-x-3 text-xs">
            Lost the API key?
            <Button variant="outline" size="sm" disabled={createKey.isPending} onClick={create}>
              Create a new one in this file
            </Button>
          </p>
        )
      }
    />
  )
}
