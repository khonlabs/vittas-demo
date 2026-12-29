import { Await, createFileRoute } from '@tanstack/react-router'
import { Suspense, use } from 'react'
import { orders } from '../server/orders'
import { pause } from '../server/pause'

const later = pause(0)

/** Fails only on the server, and only after the first part of the page was sent */
function Broken() {
  use(later)
  if (typeof window === 'undefined') throw new Error('This part cannot be drawn')
  return <i>drawn by the browser</i>
}

export const Route = createFileRoute('/stream')({
  validateSearch: (search): { broken?: boolean } => (search.broken ? { broken: true } : {}),
  loader: () => ({ order: pause(30).then(() => orders.find(7)) }),
  component: Stream,
})

function Stream() {
  const { order } = Route.useLoaderData()
  const { broken } = Route.useSearch()
  return (
    <>
      <Suspense fallback="Loading">
        <Await promise={order}>{({ total }) => <b>Total {total}</b>}</Await>
      </Suspense>
      {broken && (
        <Suspense fallback="Waiting">
          <Broken />
        </Suspense>
      )}
    </>
  )
}
