import { useSuspenseQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { DeployDetails } from './deploy-details'

export function DeployPage() {
  const { project } = useScope()
  const { deployId } = useParams({ from: '/_app/deploys/$deployId' })
  const { data } = useSuspenseQuery(queries.deploy(project, deployId))
  return <DeployDetails detail={data} />
}
