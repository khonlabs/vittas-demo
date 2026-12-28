import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { FullPageLink, ListWithPanel, usePanel } from '~/components/side-panel'
import { Loaded } from '~/components/states'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { RequestDetails } from './request-details'

/** Requests on this page open in a panel. Its route needs `RequestPanelSearchSchema`, and its lists `heldWhile`. */
export function RequestsInPanel({ children }: { children: ReactNode }) {
  const { step } = usePanel()
  return (
    <ListWithPanel
      kind="Request"
      page={(traceId) => (
        <FullPageLink
          to="/traces/$traceId"
          params={{ traceId }}
          search={{ step }}
          state={{ fromPanel: true }}
        />
      )}
      details={(traceId) => <Request id={traceId} step={step} />}
    >
      {children}
    </ListWithPanel>
  )
}

function Request({ id, step }: { id: string; step?: string }) {
  const query = useQuery({ ...queries.trace(useScope().project, id), throwOnError: false })
  return (
    <Loaded query={query}>
      {/* Another line of the same request leads to another step */}
      {(detail) => <RequestDetails key={step} detail={detail} step={step} />}
    </Loaded>
  )
}
