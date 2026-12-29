import type { Metadata } from 'next'
import { Suspense } from 'react'
import { orders, wait } from '../../../lib/orders'

type Props = { params: Promise<{ id: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params
  await wait(5)
  if (id === 'no-title') throw new Error('The title failed')
  return { title: `Order ${id}` }
}

async function Payments({ id }: { id: string }) {
  await wait(20)
  if (id === 'late') throw new Error('The payments failed')
  return <p>Paid</p>
}

export default async function OrderPage({ params }: Props) {
  const { id } = await params
  console.log(`Page of order ${id}`)
  const order = await orders.find(id)
  return (
    <main>
      <h1>Order {order.id}</h1>
      <Suspense fallback="Loading">
        <Payments id={id} />
      </Suspense>
    </main>
  )
}
