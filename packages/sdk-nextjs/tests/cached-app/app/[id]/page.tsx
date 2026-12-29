import { counter, traceService } from '@vittas/nextjs'

const shown = counter('orders.shown')

const orders = traceService(
  {
    /** Long enough to be a step */
    price(id: string) {
      const start = performance.now()
      while (performance.now() - start < 3);
      return id.length
    },
    check(id: string) {
      throw new Error(`Nobody knows ${id}`)
    },
  },
  'orders',
)

export const generateStaticParams = () => [{ id: 'known' }]

/** Next.js makes this page in advance, or when someone first asks for it. It then refuses everything that is another each time. */
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  console.log(`order ${id}`)
  shown.add(1)
  try {
    orders.check(id)
  } catch {
    // The page can do without
  }
  return <p>Price {orders.price(id)}</p>
}
