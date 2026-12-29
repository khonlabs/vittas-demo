import { createFileRoute } from '@tanstack/react-router'
import { getOrder, payOrder } from '../server/orders'

export const Route = createFileRoute('/orders/$orderId')({
  loader: ({ params }) => getOrder({ data: { id: Number(params.orderId) } }),
  component: Order,
})

function Order() {
  const { id, total } = Route.useLoaderData()
  return (
    <button type="button" onClick={() => payOrder({ data: { id } })}>
      Pay {total}
    </button>
  )
}
