import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { FullPageLink, ListWithPanel } from '~/components/side-panel'
import { Loaded } from '~/components/states'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { DeployDetails } from './deploy-details'

/** Deploys on this page open in a panel. */
export const DeploysInPanel = ({ children }: { children: ReactNode }) => (
  <ListWithPanel
    kind="Deploy"
    page={(deployId) => (
      <FullPageLink to="/deploys/$deployId" params={{ deployId }} state={{ fromPanel: true }} />
    )}
    details={(deployId) => <Details id={deployId} />}
  >
    {children}
  </ListWithPanel>
)

function Details({ id }: { id: string }) {
  const query = useQuery({ ...queries.deploy(useScope().project, id), throwOnError: false })
  return <Loaded query={query}>{(detail) => <DeployDetails detail={detail} />}</Loaded>
}
