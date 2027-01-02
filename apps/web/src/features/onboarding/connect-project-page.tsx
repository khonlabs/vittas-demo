import { useSuspenseQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { PageHeader, TextLink } from '~/components/page'
import { useCreatedKey } from '~/features/connect/created-key'
import { queries } from '~/lib/queries'
import { useProjects } from '~/lib/scope'
import { FirstConnection } from './first-connection'

/** The step after creating a project. It has an address of its own, so reloading it stays with that project. */
export function ConnectProjectPage() {
  const { project: slug } = useParams({ from: '/_focus/projects/$project/connect' })
  // This page's loader made sure the project exists
  const project = useProjects().find((found) => found.slug === slug)!
  const { apiKeys } = useSuspenseQuery(queries.connection(slug)).data
  const [created] = useCreatedKey()
  return (
    <div className="mx-auto w-full max-w-2xl">
      <PageHeader
        title={`Connect your app to ${project.name}`}
        note={
          <>
            Pick your app's framework and follow the steps, or{' '}
            <TextLink to="/" search={{ project: slug }}>
              do this later
            </TextLink>
          </>
        }
      />
      {/* Going back in the browser can lead to the one before, which has another key */}
      <FirstConnection
        key={slug}
        project={project}
        firstKey={apiKeys.some(({ id }) => id === created?.id) ? created : undefined}
      />
    </div>
  )
}
